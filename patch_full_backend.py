from pathlib import Path

server_path=Path(__file__).with_name('server.js')
s=server_path.read_text()
schema_path=Path(__file__).with_name('schema.sql')
schema=schema_path.read_text()

# Additive migration executes with the existing schema; no database recreation.
migration=Path(__file__).with_name('MIGRATION_3_0_0_FULL_FEATURES.sql').read_text()
if 'MIGRATION_3_0_0_FULL_FEATURES' not in schema:
    schema += '\n\n-- Full feature patch 3.0.0 (additive only)\n' + migration.replace('BEGIN;','').replace('COMMIT;','')
schema_path.write_text(schema)

# VAPID is initialized once instead of on every notification.
s=s.replace("const { Server } = require('socket.io');", "const { Server } = require('socket.io');\nconst webpush = require('web-push');")
needle="const pool = new Pool({\n"
assert needle in s
vapid="""let vapidReady = false;
try {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@mirafriends.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    vapidReady = true;
  }
} catch (error) {
  console.error('[push] configuração VAPID inválida:', error.message);
}

"""
s=s.replace(needle,vapid+needle,1)

# JWT supports short-lived official-account delegation; normal tokens remain byte-compatible claims.
s=s.replace('function signToken(user) {', 'function signToken(user, extraClaims = {}, ttlSeconds = TOKEN_TTL_SECONDS) {')
s=s.replace("const body = base64url(JSON.stringify({ sub: String(user.id), username: user.username, role: user.role, iat: now, exp: now + TOKEN_TTL_SECONDS }));", "const body = base64url(JSON.stringify({ sub: String(user.id), username: user.username, role: user.role, iat: now, exp: now + ttlSeconds, ...extraClaims }));")

# Re-check account activation and temporary suspensions in the auth middleware.
old="""    const result = await q('SELECT * FROM mf_users WHERE id=$1 AND is_active=TRUE', [payload.sub]);
    if (!result.rowCount) return res.status(401).json({ error: 'Conta não encontrada ou desativada.' });
    req.user = result.rows[0];
"""
new="""    let result = await q('SELECT * FROM mf_users WHERE id=$1', [payload.sub]);
    if (!result.rowCount) return res.status(401).json({ error: 'Conta não encontrada ou desativada.' });
    if (!result.rows[0].is_active) {
      const expiresAt = result.rows[0].suspended_until ? new Date(result.rows[0].suspended_until).getTime() : 0;
      if (expiresAt && expiresAt <= Date.now()) {
        await q(`UPDATE mf_users SET is_active=TRUE,suspended_until=NULL,suspension_reason='',suspension_source=NULL,updated_at=NOW() WHERE id=$1`, [payload.sub]);
        result = await q('SELECT * FROM mf_users WHERE id=$1', [payload.sub]);
      } else {
        return res.status(403).json({ error: result.rows[0].suspension_reason || 'Conta suspensa pela moderação.', suspended: true, suspended_until: result.rows[0].suspended_until });
      }
    }
    req.user = result.rows[0];
    if (payload.act_as_admin_id) {
      const actor = await q(`SELECT id,username,role,is_active FROM mf_users WHERE id=$1`, [payload.act_as_admin_id]);
      const official = await q(`SELECT id FROM mf_official_accounts WHERE user_id=$1 AND is_active=TRUE`, [payload.sub]);
      if (!actor.rowCount || !actor.rows[0].is_active || !['owner','creator','admin'].includes(actor.rows[0].role) || !official.rowCount) return res.status(401).json({ error: 'Sessão de conta oficial expirada ou revogada.' });
      req.actingAdmin = actor.rows[0];
      res.on('finish', () => {
        if (['POST','PATCH','PUT','DELETE'].includes(req.method) && res.statusCode >= 200 && res.statusCode < 400) {
          q(`INSERT INTO mf_admin_audit(actor_id,action,target,details) VALUES($1,'official_account_action',$2,$3)`, [actor.rows[0].id, `official-user:${payload.sub}`, `${req.method} ${req.path}`]).catch(err => console.error('[audit official]',err.message));
        }
      });
    }
"""
assert old in s
s=s.replace(old,new,1)

# Replace notifyUser with persistent event + web push delivery + stale subscription cleanup.
start=s.index('async function notifyUser(')
end=s.index('function visibilityClause(',start)
notify="""async function notifyUser(userId, type, payload = {}, actorId = null) {
  if (!userId) return null;
  const saved = await q('INSERT INTO mf_notifications(user_id,actor_id,notification_type,payload) VALUES($1,$2,$3,$4::jsonb) RETURNING *', [userId, actorId, type, JSON.stringify(payload)]);
  const notification = saved.rows[0];
  io.to(`user:${userId}`).emit('notification:new', { ...notification, type, actor_id: actorId, ...payload });
  if (vapidReady) {
    const subscriptions = await q('SELECT id,endpoint,subscription FROM mf_push_subscriptions WHERE user_id=$1', [userId]).catch(() => ({ rows: [] }));
    const pushPayload = JSON.stringify({
      title: payload.title || (type === 'message' ? 'Nova mensagem · MiraFriends' : 'MiraFriends'),
      body: clean(payload.body || 'Você tem uma nova atualização.', 180),
      type, id: Number(notification.id), notification_id: Number(notification.id),
      payload, url: payload.url || '/', tag: `${type}-${notification.id}`
    });
    const results = await Promise.allSettled(subscriptions.rows.map(async row => {
      try { await webpush.sendNotification(row.subscription, pushPayload, { TTL: 60 * 60, urgency: 'normal' }); }
      catch (error) {
        if ([404,410].includes(Number(error.statusCode))) await q('DELETE FROM mf_push_subscriptions WHERE id=$1', [row.id]);
        throw error;
      }
    }));
    const failed = results.filter(result => result.status === 'rejected');
    if (failed.length) console.warn(`[push] ${failed.length} envio(s) falharam para user:${userId}`);
  }
  return notification;
}
"""
s=s[:start]+notify+s[end:]

# Login shows a reason for suspension and automatically lifts expired temporary sanctions.
old="""  const result = await q(`SELECT * FROM mf_users WHERE LOWER(username)=LOWER($1)
    OR LOWER(COALESCE(email,''))=LOWER($1) LIMIT 1`, [username]);
  const user = result.rows[0];
  if (!user || !user.is_active || !verifyPassword(password, user.password_salt, user.password_hash)) {
    return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
  }
"""
new="""  let result = await q(`SELECT * FROM mf_users WHERE LOWER(username)=LOWER($1)
    OR LOWER(COALESCE(email,''))=LOWER($1) LIMIT 1`, [username]);
  let user = result.rows[0];
  if (!user || !verifyPassword(password, user.password_salt, user.password_hash)) return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
  if (!user.is_active) {
    const until = user.suspended_until ? new Date(user.suspended_until).getTime() : 0;
    if (until && until <= Date.now()) {
      await q(`UPDATE mf_users SET is_active=TRUE,suspended_until=NULL,suspension_reason='',suspension_source=NULL,updated_at=NOW() WHERE id=$1`, [user.id]);
      result = await q('SELECT * FROM mf_users WHERE id=$1', [user.id]); user = result.rows[0];
    } else return res.status(403).json({ error: user.suspension_reason || 'Conta suspensa pela moderação.', suspended: true, suspended_until: user.suspended_until });
  }
"""
assert old in s
s=s.replace(old,new,1)

# Private-account follow workflow replaces immediate follows for private profiles.
old="""  const target = await q('SELECT id FROM mf_users WHERE id=$1 AND is_active=TRUE', [targetId]);
  if (!target.rowCount) return res.status(404).json({ error: 'Usuário não encontrado.' });
  const existing = await q('SELECT 1 FROM mf_follows WHERE follower_id=$1 AND followed_id=$2', [req.user.id, targetId]);
  let following;
  if (existing.rowCount) {
    await q('DELETE FROM mf_follows WHERE follower_id=$1 AND followed_id=$2', [req.user.id, targetId]);
    following = false;
  } else {
    await q('INSERT INTO mf_follows(follower_id,followed_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [req.user.id, targetId]);
    following = true;
    await notifyUser(targetId, 'follow', { body: `${req.user.nickname || req.user.username} começou a seguir você.` }, req.user.id);
  }
  res.json({ following });
"""
new="""  const target = await q('SELECT id,profile_visibility,nickname FROM mf_users WHERE id=$1 AND is_active=TRUE', [targetId]);
  if (!target.rowCount) return res.status(404).json({ error: 'Usuário não encontrado.' });
  const existing = await q('SELECT 1 FROM mf_follows WHERE follower_id=$1 AND followed_id=$2', [req.user.id, targetId]);
  if (existing.rowCount) {
    await q('DELETE FROM mf_follows WHERE follower_id=$1 AND followed_id=$2', [req.user.id, targetId]);
    return res.json({ following:false, requested:false });
  }
  if (target.rows[0].profile_visibility === 'private') {
    const request = await q(`INSERT INTO mf_follow_requests(requester_id,target_id,status) VALUES($1,$2,'pending')
      ON CONFLICT(requester_id,target_id) DO UPDATE SET status='pending',created_at=NOW(),reviewed_at=NULL RETURNING id`, [req.user.id,targetId]);
    await notifyUser(targetId, 'follow_request', { body: `${req.user.nickname || req.user.username} pediu para seguir você.`, request_id:Number(request.rows[0].id) }, req.user.id);
    return res.json({ following:false, requested:true, request_id:Number(request.rows[0].id) });
  }
  await q('INSERT INTO mf_follows(follower_id,followed_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [req.user.id, targetId]);
  await notifyUser(targetId, 'follow', { body: `${req.user.nickname || req.user.username} começou a seguir você.` }, req.user.id);
  res.json({ following:true, requested:false });
"""
assert old in s
s=s.replace(old,new,1)

# Add follow request API before delete follow.
anchor="app.delete('/api/users/:id/follow', authenticate, asyncRoute(async (req, res) => {"
follow_routes="""app.get('/api/follow-requests/incoming', authenticate, asyncRoute(async (req, res) => {
  const result=await q(`SELECT r.id,r.created_at,u.id AS user_id,u.username,u.nickname,u.avatar_url,u.verified
    FROM mf_follow_requests r JOIN mf_users u ON u.id=r.requester_id
    WHERE r.target_id=$1 AND r.status='pending' ORDER BY r.created_at DESC LIMIT 100`,[req.user.id]);
  res.json({requests:result.rows});
}));
app.post('/api/follow-requests/:id/respond', authenticate, asyncRoute(async (req,res)=>{
  const accept=req.body.accept===true;
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const found=await client.query(`SELECT * FROM mf_follow_requests WHERE id=$1 AND target_id=$2 AND status='pending' FOR UPDATE`,[req.params.id,req.user.id]);
    if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Solicitação não encontrada.'});}
    const row=found.rows[0];
    await client.query(`UPDATE mf_follow_requests SET status=$2,reviewed_at=NOW() WHERE id=$1`,[row.id,accept?'accepted':'declined']);
    if(accept) await client.query('INSERT INTO mf_follows(follower_id,followed_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[row.requester_id,row.target_id]);
    await client.query('COMMIT');
    if(accept) await notifyUser(row.requester_id,'follow_request_accepted',{body:`${req.user.nickname||req.user.username} aceitou sua solicitação para seguir.`},req.user.id);
    res.json({accepted:accept});
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
}));
"""
assert anchor in s
s=s.replace(anchor,follow_routes+anchor,1)

# Presence status endpoint and heartbeat.
anchor="app.post('/api/presence/heartbeat', authenticate, asyncRoute(async (req, res) => {"
presence_route="""app.get('/api/users/:id/presence', authenticate, asyncRoute(async(req,res)=>{
  if(!isId(req.params.id))return res.status(400).json({error:'Usuário inválido.'});
  const result=await q('SELECT id,last_seen_at FROM mf_users WHERE id=$1 AND is_active=TRUE',[req.params.id]);
  if(!result.rowCount)return res.status(404).json({error:'Usuário não encontrado.'});
  const last=result.rows[0].last_seen_at;
  res.json({user_id:Number(result.rows[0].id),online:Boolean(last&&Date.now()-new Date(last).getTime()<120000),last_seen_at:last||null});
}));
"""
assert anchor in s
s=s.replace(anchor,presence_route+anchor,1)

# Harden and complete Web Push API; public-key reflects actual initialized VAPID config.
start=s.index("app.get('/api/push/public-key'")
end=s.index("app.get('/api/realtime/config'",start)
push="""app.get('/api/push/public-key', (_req, res) => res.json({ configured: vapidReady, public_key: vapidReady ? process.env.VAPID_PUBLIC_KEY : null }));
app.post('/api/push/subscribe', authenticate, asyncRoute(async (req, res) => {
  const sub = req.body.subscription || req.body;
  let endpoint;
  try { endpoint=new URL(String(sub?.endpoint||'')); } catch { return res.status(400).json({error:'Endpoint Push inválido.'}); }
  if(endpoint.protocol!=='https:' || !sub?.keys?.p256dh || !sub?.keys?.auth) return res.status(400).json({ error: 'Inscrição Push inválida.' });
  const count=await q('SELECT COUNT(*)::int AS n FROM mf_push_subscriptions WHERE user_id=$1',[req.user.id]);
  const existing=await q('SELECT id FROM mf_push_subscriptions WHERE user_id=$1 AND endpoint=$2',[req.user.id,endpoint.href]);
  if(!existing.rowCount&&Number(count.rows[0].n)>=10)return res.status(429).json({error:'Limite de 10 aparelhos inscritos por conta.'});
  await q(`INSERT INTO mf_push_subscriptions(user_id,endpoint,subscription) VALUES($1,$2,$3::jsonb)
    ON CONFLICT(user_id,endpoint) DO UPDATE SET subscription=EXCLUDED.subscription`, [req.user.id, endpoint.href, JSON.stringify({...sub,endpoint:endpoint.href})]);
  res.status(201).json({ subscribed: true, vapid_configured:vapidReady });
}));
app.delete('/api/push/subscribe', authenticate, asyncRoute(async (req, res) => {
  await q('DELETE FROM mf_push_subscriptions WHERE user_id=$1 AND endpoint=$2', [req.user.id, clean(req.body.endpoint,3000)]);
  res.json({ subscribed: false });
}));
app.post('/api/push/test', authenticate, asyncRoute(async (req,res)=>{
  if(!vapidReady)return res.status(503).json({error:'VAPID não está configurado no servidor.'});
  const subs=await q('SELECT id,subscription FROM mf_push_subscriptions WHERE user_id=$1',[req.user.id]);
  const results=await Promise.allSettled(subs.rows.map(async row=>{
    try{await webpush.sendNotification(row.subscription,JSON.stringify({title:'MiraFriends',body:'Notificação de teste recebida!',type:'test',url:'/'}),{TTL:120});}
    catch(error){if([404,410].includes(Number(error.statusCode)))await q('DELETE FROM mf_push_subscriptions WHERE id=$1',[row.id]);throw error;}
  }));
  const sent=results.filter(r=>r.status==='fulfilled').length;
  res.json({sent_count:sent,failed_count:results.length-sent,subscription_count:subs.rowCount});
}));
"""
s=s[:start]+push+s[end:]

# Fix message media classification for the legacy direct endpoint too.
s=s.replace("media ? 'image' : clean(req.body.media_type || 'none',20)", "media ? (media.mime_type.startsWith('audio/')?'audio':media.mime_type.startsWith('video/')?'video':media.mime_type==='image/gif'?'gif':'image') : clean(req.body.media_type || 'none',20)")
s=s.replace("const body = clean(req.body.body || req.body.text, 5000);\n  let media = null;\n  if (req.body.media_data) media = await saveMedia(req.body.media_data, req.user.id, 'private', 6 * 1024 * 1024);", "const body = clean(req.body.body || req.body.text, 5000);\n  let media = null;\n  if (req.body.media_data) media = await saveMedia(req.body.media_data, req.user.id, 'private', 6 * 1024 * 1024);",1)
s=s.replace("VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [req.user.id, otherId, body, media ? (media.mime_type.startsWith('audio/') ? 'audio' : 'image') : 'none', conversationId, media?.id || null]);", "VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [req.user.id, otherId, body, media ? (media.mime_type.startsWith('audio/') ? 'audio' : media.mime_type.startsWith('video/') ? 'video' : media.mime_type === 'image/gif' ? 'gif' : 'image') : 'none', conversationId, media?.id || null]);")

# Message edit/delete endpoints before message read marker.
anchor="app.post('/api/messages/:id/read', authenticate, asyncRoute(async (req, res) => {"
message_routes="""app.patch('/api/messages/:id', authenticate, asyncRoute(async(req,res)=>{
  const body=clean(req.body.body??req.body.text,5000);
  if(!body)return res.status(400).json({error:'Mensagem vazia.'});
  const current=await q('SELECT * FROM mf_messages WHERE id=$1',[req.params.id]);
  if(!current.rowCount)return res.status(404).json({error:'Mensagem não encontrada.'});
  if(Number(current.rows[0].sender_id)!==Number(req.user.id))return res.status(403).json({error:'Só quem enviou pode editar esta mensagem.'});
  if(current.rows[0].deleted_at)return res.status(409).json({error:'Mensagem já foi apagada.'});
  const updated=await q('UPDATE mf_messages SET body=$2,edited_at=NOW() WHERE id=$1 RETURNING *',[req.params.id,body]);
  const item=updated.rows[0];
  if(item.conversation_id)await addConversationEvent(item.conversation_id,'conversation:message:update',{message:item});
  io.to(`user:${item.recipient_id}`).emit('message:update',{message:item});
  res.json({message:item});
}));
app.delete('/api/messages/:id', authenticate, asyncRoute(async(req,res)=>{
  const current=await q('SELECT * FROM mf_messages WHERE id=$1',[req.params.id]);
  if(!current.rowCount)return res.status(404).json({error:'Mensagem não encontrada.'});
  const row=current.rows[0];
  const scope=req.query.scope==='me'?'me':'everyone';
  if(scope==='me'){
    if(Number(row.sender_id)!==Number(req.user.id)&&Number(row.recipient_id)!==Number(req.user.id))return res.status(403).json({error:'Acesso negado.'});
    await q('INSERT INTO mf_message_hidden_for(message_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[row.id,req.user.id]);
    return res.json({deleted:true,scope:'me'});
  }
  if(Number(row.sender_id)!==Number(req.user.id)&&!isAdmin(req.user))return res.status(403).json({error:'Só quem enviou pode apagar para todos.'});
  if(!isAdmin(req.user)&&Date.now()-new Date(row.created_at).getTime()>15*60*1000)return res.status(403).json({error:'O prazo para apagar para todos é de 15 minutos. Você ainda pode apagar só para você.'});
  await q(`UPDATE mf_messages SET body='',media_url=NULL,media_id=NULL,media_type='none',deleted_at=NOW() WHERE id=$1`,[row.id]);
  const item={id:Number(row.id),conversation_id:row.conversation_id,deleted:true,deleted_at:nowIso()};
  if(row.conversation_id)await addConversationEvent(row.conversation_id,'conversation:message:deleted',item);
  io.to(`user:${row.recipient_id}`).emit('message:deleted',item);
  io.to(`user:${row.sender_id}`).emit('message:deleted',item);
  res.json({deleted:true,scope:'everyone'});
}));
"""
assert anchor in s
s=s.replace(anchor,message_routes+anchor,1)

# Hide/mark deleted messages in conversation and legacy direct conversation loaders.
s=s.replace("const messages = await q(`SELECT m.id,m.sender_id,m.recipient_id,m.body,m.media_url,m.media_type,m.read_at,m.created_at,\n      CASE WHEN m.media_id IS NOT NULL OR m.media_url IS NOT NULL THEN 1 ELSE 0 END AS has_media\n    FROM mf_messages m WHERE m.conversation_id=$1 ORDER BY m.created_at ASC,m.id ASC LIMIT 500`, [conversationId]);", "const messages = await q(`SELECT m.id,m.sender_id,m.recipient_id,CASE WHEN m.deleted_at IS NOT NULL THEN 'Mensagem apagada' ELSE m.body END AS body,CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.media_url END AS media_url,CASE WHEN m.deleted_at IS NOT NULL THEN 'none' ELSE m.media_type END AS media_type,m.read_at,m.created_at,m.edited_at,m.deleted_at,\n      CASE WHEN m.deleted_at IS NULL AND (m.media_id IS NOT NULL OR m.media_url IS NOT NULL) THEN 1 ELSE 0 END AS has_media\n    FROM mf_messages m LEFT JOIN mf_message_hidden_for h ON h.message_id=m.id AND h.user_id=$2\n    WHERE m.conversation_id=$1 AND h.message_id IS NULL ORDER BY m.created_at ASC,m.id ASC LIMIT 500`, [conversationId,userId]);")
s=s.replace("SELECT m.*,CASE WHEN m.media_id IS NOT NULL OR m.media_url IS NOT NULL THEN 1 ELSE 0 END AS has_media\n    FROM mf_messages m WHERE (m.sender_id=$1 AND m.recipient_id=$2) OR (m.sender_id=$2 AND m.recipient_id=$1)\n    ORDER BY m.created_at ASC LIMIT 500`, [req.user.id, otherId]);", "SELECT m.*,CASE WHEN m.deleted_at IS NOT NULL THEN 'Mensagem apagada' ELSE m.body END AS body,CASE WHEN m.deleted_at IS NOT NULL THEN 'none' ELSE m.media_type END AS media_type,CASE WHEN m.deleted_at IS NULL AND (m.media_id IS NOT NULL OR m.media_url IS NOT NULL) THEN 1 ELSE 0 END AS has_media\n    FROM mf_messages m LEFT JOIN mf_message_hidden_for h ON h.message_id=m.id AND h.user_id=$1 WHERE h.message_id IS NULL AND ((m.sender_id=$1 AND m.recipient_id=$2) OR (m.sender_id=$2 AND m.recipient_id=$1))\n    ORDER BY m.created_at ASC LIMIT 500`, [req.user.id, otherId]);")

# Private message media endpoint refuses deleted media.
s=s.replace("if (!message.rowCount) return res.status(404).end();\n  const row = message.rows[0];", "if (!message.rowCount || message.rows[0].deleted_at) return res.status(404).end();\n  const row = message.rows[0];",1)

# Add fixed video/audio call type in Miraculous call creation and limit signalling payload size.
s=s.replace("  const id = crypto.randomUUID();\n  await q('INSERT INTO mf_miraculous_calls(id,caller_id,miraculous_keys) VALUES($1,$2,$3::jsonb)', [id, req.user.id, JSON.stringify(keys)]);", "  const callType=req.body.call_type==='video'?'video':'voice';\n  const id = crypto.randomUUID();\n  await q('INSERT INTO mf_miraculous_calls(id,caller_id,miraculous_keys,call_type) VALUES($1,$2,$3::jsonb,$4)', [id, req.user.id, JSON.stringify(keys),callType]);")
s=s.replace("  if (!isId(targetId) || Number(targetId) === Number(req.user.id) || !req.body.signal || typeof req.body.signal !== 'object') return res.status(400).json({ error: 'Sinal WebRTC inválido.' });", "  if (!isId(targetId) || Number(targetId) === Number(req.user.id) || !req.body.signal || typeof req.body.signal !== 'object') return res.status(400).json({ error: 'Sinal WebRTC inválido.' });\n  if (Buffer.byteLength(JSON.stringify(req.body.signal))>128*1024) return res.status(413).json({error:'Sinal WebRTC maior que o limite permitido.'});")

# Reports prevent repeated same reporter on same target. Count distinct valid reports only after moderator review.
old="""  const result = await q(`INSERT INTO mf_reports(reporter_id,target_type,target_id,reason,submitted_content)
    VALUES($1,$2,$3,$4,$5) RETURNING id,created_at`, [req.user.id, type, req.body.target_id, reason, clean(req.body.submitted_content, 2000)]);
  res.status(201).json({ report:result.rows[0], submitted:true });
"""
new="""  const exists=await q('SELECT id FROM mf_reports WHERE reporter_id=$1 AND target_type=$2 AND target_id=$3 ORDER BY created_at DESC LIMIT 1',[req.user.id,type,req.body.target_id]);
  if(exists.rowCount)return res.status(409).json({error:'Você já enviou uma denúncia para este conteúdo/conta. A equipe pode revisar a denúncia existente.'});
  if(type==='user'){
    const target=await q('SELECT id FROM mf_users WHERE id=$1 AND is_active=TRUE',[req.body.target_id]);
    if(!target.rowCount)return res.status(404).json({error:'Conta denunciada não encontrada.'});
  }else{
    const target=await q('SELECT id FROM mf_posts WHERE id=$1',[req.body.target_id]);
    if(!target.rowCount)return res.status(404).json({error:'Publicação denunciada não encontrada.'});
  }
  const result = await q(`INSERT INTO mf_reports(reporter_id,target_type,target_id,reason,submitted_content)
    VALUES($1,$2,$3,$4,$5) RETURNING id,created_at`, [req.user.id, type, req.body.target_id, reason, clean(req.body.submitted_content, 2000)]);
  res.status(201).json({ report:result.rows[0], submitted:true });
"""
assert old in s
s=s.replace(old,new,1)

# Admin dashboard includes online/offline and all key totals using a consistent 2-minute presence window.
old="""  const result = await q(`SELECT
    (SELECT COUNT(*)::int FROM mf_users) AS users,
    (SELECT COUNT(*)::int FROM mf_posts) AS posts,
    (SELECT COUNT(*)::int FROM mf_reports WHERE status IN ('open','reviewing')) AS pending_reports,
    (SELECT COUNT(*)::int FROM mf_game_rooms WHERE status='lobby') AS game_lobbies,
    (SELECT COUNT(*)::int FROM mf_game_rooms WHERE status='playing') AS games_active,
    (SELECT COUNT(*)::int FROM mf_miraculous_calls WHERE status IN ('ringing','active','accepted')) AS miraculous_calls_active`);
  res.json({ ...result.rows[0], version:API_VERSION });
"""
new="""  const result = await q(`SELECT
    (SELECT COUNT(*)::int FROM mf_users) AS users,
    (SELECT COUNT(*)::int FROM mf_users WHERE is_active=TRUE AND last_seen_at>NOW()-INTERVAL '2 minutes') AS users_online,
    (SELECT COUNT(*)::int FROM mf_users WHERE is_active=TRUE AND (last_seen_at IS NULL OR last_seen_at<=NOW()-INTERVAL '2 minutes')) AS users_offline,
    (SELECT COUNT(*)::int FROM mf_posts) AS posts,
    (SELECT COUNT(*)::int FROM mf_messages) AS messages,
    (SELECT COUNT(*)::int FROM mf_reports WHERE status IN ('open','reviewing')) AS pending_reports,
    (SELECT COUNT(*)::int FROM mf_users WHERE is_active=FALSE) AS suspended_accounts,
    (SELECT COUNT(*)::int FROM mf_users WHERE is_active=FALSE AND suspended_until IS NULL) AS banned_accounts,
    (SELECT COUNT(*)::int FROM mf_official_accounts WHERE is_active=TRUE) AS official_accounts,
    (SELECT COUNT(*)::int FROM mf_game_rooms WHERE status='lobby') AS game_lobbies,
    (SELECT COUNT(*)::int FROM mf_game_rooms WHERE status='playing') AS games_active,
    (SELECT COUNT(*)::int FROM mf_miraculous_calls WHERE status IN ('ringing','active','accepted')) AS miraculous_calls_active,
    (SELECT COUNT(*)::int FROM mf_push_subscriptions) AS push_devices,
    (SELECT COUNT(*)::int FROM mf_stories WHERE expires_at>NOW()) AS active_stories`);
  res.json({ ...result.rows[0], version:API_VERSION, database_connected:true, push_configured:vapidReady });
"""
assert old in s
s=s.replace(old,new,1)

# Moderation review: threshold is >3 (four distinct valid reporters), temporary 24-hour suspension, logged and notified.
old="""  const status = ['reviewing','resolved','dismissed'].includes(req.body.status) ? req.body.status : null;
  if (!status) return res.status(400).json({ error:'Status da denúncia inválido.' });
  const note = clean(req.body.review_note,2000);
  const result = await q(`UPDATE mf_reports SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=NOW()
    WHERE id=$1 RETURNING *`, [req.params.id,status,note,req.user.id]);
  if (!result.rowCount) return res.status(404).json({ error:'Denúncia não encontrada.' });
  await writeAdminAudit(req.user.id, 'report_updated', `report:${req.params.id}`, `Status: ${status}${note ? `; Nota: ${note}` : ''}`);
  res.json({ report:result.rows[0] });
"""
new="""  const status = ['reviewing','resolved','dismissed'].includes(req.body.status) ? req.body.status : null;
  if (!status) return res.status(400).json({ error:'Status da denúncia inválido.' });
  const note = clean(req.body.review_note,2000);
  const valid = typeof req.body.is_valid==='boolean' ? req.body.is_valid : null;
  const result = await q(`UPDATE mf_reports SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=NOW(),is_valid=COALESCE($5,is_valid)
    WHERE id=$1 RETURNING *`, [req.params.id,status,note,req.user.id,valid]);
  if (!result.rowCount) return res.status(404).json({ error:'Denúncia não encontrada.' });
  let sanction=null;
  if(result.rows[0].is_valid){
    const report=result.rows[0];
    let targetUserId=report.target_type==='user'?Number(report.target_id):null;
    if(report.target_type==='post'){
      const owner=await q('SELECT user_id FROM mf_posts WHERE id=$1',[report.target_id]);
      if(owner.rowCount)targetUserId=Number(owner.rows[0].user_id);
    }
    if(targetUserId){
      const count=await q(`SELECT COUNT(DISTINCT reporter_id)::int AS total FROM mf_reports WHERE target_type=$1 AND target_id=$2 AND is_valid=TRUE`,[report.target_type,report.target_id]);
      if(Number(count.rows[0].total)>3){
        const target=await q('SELECT id,role,is_active,suspended_until FROM mf_users WHERE id=$1',[targetUserId]);
        if(target.rowCount&&!['owner','creator'].includes(target.rows[0].role)&&target.rows[0].is_active){
          const reason='Suspensão temporária automática após quatro ou mais denúncias distintas validadas pela equipe. A decisão pode ser revisada.';
          const until=new Date(Date.now()+24*60*60*1000);
          await q(`UPDATE mf_users SET is_active=FALSE,suspended_until=$2,suspension_reason=$3,suspension_source='valid_reports',updated_at=NOW() WHERE id=$1`,[targetUserId,until,reason]);
          await q(`INSERT INTO mf_moderation_actions(user_id,action_type,reason,report_id,actor_id,expires_at) VALUES($1,'temporary_suspend',$2,$3,$4,$5)`,[targetUserId,reason,report.id,req.user.id,until]);
          await writeAdminAudit(req.user.id,'automatic_temporary_suspension',`user:${targetUserId}`,`Alvo recebeu ${count.rows[0].total} denúncias válidas distintas; suspensão de 24 horas.`);
          await notifyUser(targetUserId,'account_suspended',{body:reason,reason,until:until.toISOString()});
          sanction={user_id:targetUserId,type:'temporary',until:until.toISOString()};
        }
      }
    }
  }
  await writeAdminAudit(req.user.id, 'report_updated', `report:${req.params.id}`, `Status: ${status}; válida: ${result.rows[0].is_valid}${note ? `; Nota: ${note}` : ''}`);
  res.json({ report:result.rows[0], sanction });
"""
assert old in s
s=s.replace(old,new,1)

# Manual suspend endpoint saves a reason; add permanent ban/unban route.
old="""  await q('UPDATE mf_users SET is_active=$2,updated_at=NOW() WHERE id=$1', [req.params.id, !suspended]);
  await writeAdminAudit(req.user.id, suspended ? 'user_suspended' : 'user_reactivated', `user:${req.params.id}`, `Conta ${suspended ? 'suspensa' : 'reativada'}.`);
  res.json({ suspended });
"""
new="""  const reason=clean(req.body.reason,1000) || (suspended?'Suspensão administrativa.':'');
  await q(`UPDATE mf_users SET is_active=$2,suspended_until=NULL,suspension_reason=$3,suspension_source=$4,updated_at=NOW() WHERE id=$1`, [req.params.id, !suspended, reason, suspended?'manual':null]);
  if(suspended)await q(`INSERT INTO mf_moderation_actions(user_id,action_type,reason,actor_id) VALUES($1,'manual_suspend',$2,$3)`,[req.params.id,reason,req.user.id]);
  await writeAdminAudit(req.user.id, suspended ? 'user_suspended' : 'user_reactivated', `user:${req.params.id}`, `Conta ${suspended ? 'suspensa' : 'reativada'}. ${reason}`);
  if(suspended)await notifyUser(req.params.id,'account_suspended',{body:reason,reason});
  else await notifyUser(req.params.id,'account_reactivated',{body:'Sua conta foi reativada pela equipe.'});
  res.json({ suspended, reason });
"""
assert old in s
s=s.replace(old,new,1)

# Add explicit ban/unban endpoint and account suspension history.
anchor="app.patch('/api/admin/users/:id/role', authenticate, requireOwner, asyncRoute(async (req, res) => {"
ban="""app.patch('/api/admin/users/:id/ban', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
  if(!isId(req.params.id)||Number(req.params.id)===Number(req.user.id))return res.status(400).json({error:'Conta de destino inválida.'});
  const banned=req.body.banned===true;
  const target=await q('SELECT id,role FROM mf_users WHERE id=$1',[req.params.id]);
  if(!target.rowCount)return res.status(404).json({error:'Conta não encontrada.'});
  if(['owner','creator'].includes(target.rows[0].role)&&req.user.role!=='creator')return res.status(403).json({error:'Esta conta está protegida.'});
  const reason=clean(req.body.reason,1000)||(banned?'Banimento administrativo.':'');
  await q(`UPDATE mf_users SET is_active=$2,suspended_until=NULL,suspension_reason=$3,suspension_source=$4,updated_at=NOW() WHERE id=$1`,[req.params.id,!banned,reason,banned?'manual_ban':null]);
  await q(`INSERT INTO mf_moderation_actions(user_id,action_type,reason,actor_id) VALUES($1,$2,$3,$4)`,[req.params.id,banned?'permanent_ban':'unban',reason,req.user.id]);
  await writeAdminAudit(req.user.id,banned?'user_banned':'user_unbanned',`user:${req.params.id}`,reason);
  await notifyUser(req.params.id,banned?'account_banned':'account_reactivated',{body:banned?reason:'Sua conta foi reativada.',reason});
  res.json({banned,reason});
}));
app.get('/api/admin/users/:id/moderation-history', authenticate, requireStaff, asyncRoute(async(req,res)=>{
  if(!isId(req.params.id))return res.status(400).json({error:'Conta inválida.'});
  const result=await q(`SELECT id,action_type,reason,report_id,actor_id,expires_at,created_at FROM mf_moderation_actions WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100`,[req.params.id]);
  res.json({actions:result.rows});
}));
"""
assert anchor in s
s=s.replace(anchor,ban+anchor,1)

# Official accounts management API and delegated identity sessions.
anchor="app.get('/api/admin/audit', authenticate, requireStaff, asyncRoute(async (_req, res) => {"
official="""app.get('/api/admin/official-accounts', authenticate, requireStaff, asyncRoute(async(_req,res)=>{
  const result=await q(`SELECT oa.id,oa.user_id,oa.display_name,oa.is_active,oa.created_at,oa.updated_at,
    u.username,u.nickname,u.bio,u.avatar_url,u.banner_url,u.verified,u.miraculous
    FROM mf_official_accounts oa JOIN mf_users u ON u.id=oa.user_id ORDER BY oa.created_at DESC`);
  res.json({accounts:result.rows.map(row=>({...row,id:Number(row.id),user_id:Number(row.user_id)}))});
}));
app.post('/api/admin/official-accounts', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
  const username=clean(req.body.username,20).toLowerCase();
  const nickname=clean(req.body.nickname||req.body.display_name,50);
  const display=clean(req.body.display_name||nickname,80);
  const bio=clean(req.body.bio,1000);
  if(!/^[a-z0-9_.-]{3,20}$/.test(username)||!nickname||!display)return res.status(400).json({error:'Informe usuário válido, apelido e nome de exibição.'});
  const credentials=passwordHash(crypto.randomBytes(36).toString('base64url'));
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const user=await client.query(`INSERT INTO mf_users(username,nickname,password_hash,password_salt,bio) VALUES($1,$2,$3,$4,$5) RETURNING id,username,nickname`,[username,nickname,credentials.hash,credentials.salt,bio]);
    const account=await client.query(`INSERT INTO mf_official_accounts(user_id,display_name,managed_by) VALUES($1,$2,$3) RETURNING *`,[user.rows[0].id,display,req.user.id]);
    await client.query(`INSERT INTO mf_admin_audit(actor_id,action,target,details) VALUES($1,'official_account_created',$2,$3)`,[req.user.id,`official:${account.rows[0].id}`,`Conta oficial @${username} criada.`]);
    await client.query('COMMIT');
    res.status(201).json({account:{...account.rows[0],username,nickname},requires_session:true});
  }catch(error){await client.query('ROLLBACK').catch(()=>{});if(error.code==='23505')return res.status(409).json({error:'Este usuário já existe.'});throw error;}finally{client.release();}
}));
app.patch('/api/admin/official-accounts/:id', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
  if(!isId(req.params.id))return res.status(400).json({error:'Identificador inválido.'});
  const found=await q(`SELECT oa.user_id FROM mf_official_accounts oa WHERE oa.id=$1 AND oa.is_active=TRUE`,[req.params.id]);
  if(!found.rowCount)return res.status(404).json({error:'Conta oficial não encontrada.'});
  const userId=found.rows[0].user_id;
  const fields=[],values=[userId];
  const set=(column,value)=>{values.push(value);fields.push(`${column}=$${values.length}`);};
  if(Object.hasOwn(req.body,'nickname'))set('nickname',clean(req.body.nickname,50));
  if(Object.hasOwn(req.body,'bio'))set('bio',clean(req.body.bio,1000));
  if(req.body.avatar_data){const media=await saveMedia(req.body.avatar_data,userId,'public',2*1024*1024);set('avatar_url',media.url);}
  if(req.body.banner_data){const media=await saveMedia(req.body.banner_data,userId,'public',4*1024*1024);set('banner_url',media.url);}
  if(fields.length){fields.push('updated_at=NOW()');await q(`UPDATE mf_users SET ${fields.join(',')} WHERE id=$1`,values);}
  if(Object.hasOwn(req.body,'display_name'))await q('UPDATE mf_official_accounts SET display_name=$2,updated_at=NOW() WHERE id=$1',[req.params.id,clean(req.body.display_name,80)]);
  const updated=await q(`SELECT oa.*,u.username,u.nickname,u.bio,u.avatar_url,u.banner_url FROM mf_official_accounts oa JOIN mf_users u ON u.id=oa.user_id WHERE oa.id=$1`,[req.params.id]);
  await writeAdminAudit(req.user.id,'official_account_updated',`official:${req.params.id}`,'Perfil oficial atualizado.');
  res.json({account:updated.rows[0]});
}));
app.delete('/api/admin/official-accounts/:id', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
  const found=await q('SELECT user_id FROM mf_official_accounts WHERE id=$1 AND is_active=TRUE',[req.params.id]);
  if(!found.rowCount)return res.status(404).json({error:'Conta oficial não encontrada.'});
  await q('UPDATE mf_official_accounts SET is_active=FALSE,disabled_at=NOW(),updated_at=NOW() WHERE id=$1',[req.params.id]);
  await q('UPDATE mf_users SET is_active=FALSE,suspension_reason=$2,suspension_source=\'official_account_disabled\',updated_at=NOW() WHERE id=$1',[found.rows[0].user_id,'Conta oficial desativada pela equipe.']);
  await writeAdminAudit(req.user.id,'official_account_disabled',`official:${req.params.id}`,'Conta oficial desativada sem apagar histórico.');
  res.json({disabled:true});
}));
app.post('/api/admin/official-accounts/:id/session', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
  const found=await q(`SELECT u.* FROM mf_official_accounts oa JOIN mf_users u ON u.id=oa.user_id WHERE oa.id=$1 AND oa.is_active=TRUE AND u.is_active=TRUE`,[req.params.id]);
  if(!found.rowCount)return res.status(404).json({error:'Conta oficial não está ativa.'});
  const delegated=signToken(found.rows[0],{act_as_admin_id:Number(req.user.id),official_account_id:Number(req.params.id)},8*60*60);
  await writeAdminAudit(req.user.id,'official_account_session_started',`official:${req.params.id}`,`Sessão de @${found.rows[0].username} iniciada por ${req.user.username}.`);
  res.json({token:delegated,expires_in:8*60*60,user:await userForClient(found.rows[0])});
}));
"""
assert anchor in s
s=s.replace(anchor,official+anchor,1)

# Admin overview endpoint for stats includes official users and all totals, query already extended.
# Admin reports now show validity and target owner's account name.
s=s.replace("const result = await q(`SELECT r.*,u.nickname AS reporter_username\n    FROM mf_reports r LEFT JOIN mf_users u ON u.id=r.reporter_id", "const result = await q(`SELECT r.*,u.nickname AS reporter_username,CASE WHEN r.target_type='user' THEN (SELECT nickname FROM mf_users WHERE id=r.target_id) ELSE (SELECT us.nickname FROM mf_posts p JOIN mf_users us ON us.id=p.user_id WHERE p.id=r.target_id) END AS target_username\n    FROM mf_reports r LEFT JOIN mf_users u ON u.id=r.reporter_id")

# Update public root default (Render can override with PUBLIC_BASE_URL).
s=s.replace("process.env.PUBLIC_BASE_URL || 'https://mirafriends-big-update.onrender.com'", "process.env.PUBLIC_BASE_URL || 'https://new-mirafriends.onrender.com'")

# Feature flags and health: report actual push config and additional server features.
s=s.replace("features: ['auth', 'profiles', 'feed', 'stories', 'videos', 'messages', 'notifications', 'kwamis', 'miraculous', 'miraculous-calls', 'online-games', 'events', 'push-opt-in']", "features: ['auth','profiles','feed','stories-24h','videos','messages-edit-delete','messages-private-media','account-backup-api','follow-requests','notifications','web-push','presence','kwamis','miraculous','voice-video-signaling','online-games','events','official-accounts-api','moderation-review','profile-labels'] , push_configured:vapidReady")

# Socket presence is set online on connect and stale on final disconnect; no hard delete.
s=s.replace("  socket.join(`user:${userId}`);\n  socket.on('game:watch'", "  socket.join(`user:${userId}`);\n  q('UPDATE mf_users SET last_seen_at=NOW() WHERE id=$1',[userId]).catch(()=>{});\n  io.emit('presence:update',{user_id:Number(userId),online:true,last_seen_at:nowIso()});\n  socket.on('disconnect',()=>{const room=io.sockets.adapter.rooms.get(`user:${userId}`);if(!room||room.size===0){q(\"UPDATE mf_users SET last_seen_at=NOW()-INTERVAL '3 minutes' WHERE id=$1\",[userId]).then(()=>io.emit('presence:update',{user_id:Number(userId),online:false,last_seen_at:nowIso()})).catch(()=>{});}});\n  socket.on('game:watch'")

# Expire stale story rows after archive window and mark unanswered calls missed; no user data deletion.
needle="  setInterval(() => q('DELETE FROM mf_stories WHERE expires_at<NOW()-INTERVAL \\\'7 days\\\'').catch(err => console.error('[stories cleanup]', err.message)), 6 * 60 * 60 * 1000).unref();"
if needle not in s:
    # Locate exact source line by prefix instead of hardcoding escaped content.
    lines=s.splitlines()
    match=next((line for line in lines if "DELETE FROM mf_stories WHERE expires_at" in line),None)
    if not match: raise AssertionError('Stories cleanup line not found')
    s=s.replace(match,match+"\n  setInterval(async()=>{try{const expired=await q(\"UPDATE mf_miraculous_calls SET status='missed',missed_at=NOW(),ended_at=NOW() WHERE status='ringing' AND missed_at IS NULL AND created_at<NOW()-INTERVAL '90 seconds' RETURNING id,caller_id\");for(const call of expired.rows)await notifyUser(call.caller_id,'missed_call',{body:'Você perdeu uma chamada Miraculous.' ,call_id:call.id});}catch(error){console.error('[calls cleanup]',error.message);}},15000).unref();")
else:
    s=s.replace(needle,needle+"\n  setInterval(async()=>{try{const expired=await q(\"UPDATE mf_miraculous_calls SET status='missed',missed_at=NOW(),ended_at=NOW() WHERE status='ringing' AND missed_at IS NULL AND created_at<NOW()-INTERVAL '90 seconds' RETURNING id,caller_id\");for(const call of expired.rows)await notifyUser(call.caller_id,'missed_call',{body:'Você perdeu uma chamada Miraculous.',call_id:call.id});}catch(error){console.error('[calls cleanup]',error.message);}},15000).unref();")

server_path.write_text(s)
print('Server feature patch applied.')
