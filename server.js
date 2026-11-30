'use strict';

require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { Pool } = require('pg');
const { Server } = require('socket.io');
const webpush = require('web-push');
const { parseDataUrl, stripAudioAndTranscodeVideo } = require('./media-pipeline');

const API_VERSION = '3.0.0';
const PORT = Number(process.env.PORT || 10000);
const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;
// Conta que recebe acesso owner somente dentro de sessões MiraDM, após login normal no MiraFriends.
const MIRADM_ADMIN_USERNAME = String(process.env.MIRADM_ADMIN_USERNAME || '').trim().toLowerCase();
const TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const MAX_JSON_BYTES = '24mb';

if (!DATABASE_URL) throw new Error('DATABASE_URL não configurada.');
if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('JWT_SECRET precisa ter pelo menos 32 caracteres.');

let vapidReady = false;
try {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    webpush.setVapidDetails(process.env.VAPID_SUBJECT || 'mailto:admin@mirafriends.app', process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
    vapidReady = true;
  }
} catch (error) {
  console.error('[push] configuração VAPID inválida:', error.message);
}

const pool = new Pool({
  connectionString: DATABASE_URL,
  max: Math.max(2, Math.min(20, Number(process.env.PG_POOL_MAX || 10))),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 10000,
  ssl: process.env.PGSSLMODE === 'disable' ? false : { rejectUnauthorized: false }
});

const app = express();
const server = http.createServer(app);
const allowedOrigins = (process.env.CORS_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const corsOrigin = (origin, callback) => {
  if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) return callback(null, true);
  return callback(new Error('Origem não autorizada pelo CORS.'));
};
const io = new Server(server, {
  cors: { origin: corsOrigin, methods: ['GET', 'POST', 'PATCH', 'DELETE'], credentials: false },
  transports: ['websocket', 'polling']
});

app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : process.env.TRUST_PROXY === 'true' ? true : false);
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(cors({ origin: corsOrigin, methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['Content-Type', 'Authorization', 'X-Auth-Token'] }));
app.use(express.json({ limit: MAX_JSON_BYTES }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use((req, res, next) => { res.setHeader('X-MiraFriends-API-Version', API_VERSION); next(); });

const q = (sql, params = []) => pool.query(sql, params);
const asyncRoute = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clean = (value, max = 5000) => String(value ?? '').trim().slice(0, max);
const isId = value => /^\d+$/.test(String(value));
const asInt = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const isAdmin = user => !!user && ['creator', 'owner', 'admin'].includes(user.role);
const isCreator = user => !!user && (['creator', 'owner'].includes(user.role) || user.creator_badge === true);
const nowIso = () => new Date().toISOString();
const safeJson = (value, fallback = {}) => { try { return typeof value === 'string' ? JSON.parse(value) : (value ?? fallback); } catch { return fallback; } };
function makeRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  return [...bytes].map(byte => alphabet[byte % alphabet.length]).join('');
}

const MIRACULOUS = [
  { slug: 'joaninha', id: 'ladybug', name: 'Joaninha', kwami: 'Tikki', color: '#e43d45', symbol: '✿' },
  { slug: 'gato', id: 'black-cat', name: 'Gato', kwami: 'Plagg', color: '#25252d', symbol: '☾' },
  { slug: 'raposa', id: 'fox', name: 'Raposa', kwami: 'Trixx', color: '#f97316', symbol: '◇' },
  { slug: 'tartaruga', id: 'turtle', name: 'Tartaruga', kwami: 'Wayzz', color: '#22a06b', symbol: '⬡' },
  { slug: 'abelha', id: 'bee', name: 'Abelha', kwami: 'Pollen', color: '#eab308', symbol: '✦' },
  { slug: 'borboleta', id: 'butterfly', name: 'Borboleta', kwami: 'Nooroo', color: '#8b5cf6', symbol: '❋' },
  { slug: 'pavao', id: 'peacock', name: 'Pavão', kwami: 'Duusu', color: '#0ea5a4', symbol: '❖' },
  { slug: 'serpente', id: 'snake', name: 'Serpente', kwami: 'Sass', color: '#65a30d', symbol: '〰' },
  { slug: 'dragao', id: 'dragon', name: 'Dragão', kwami: 'Longg', color: '#16a6a1', symbol: '◈' },
  { slug: 'cavalo', id: 'horse', name: 'Cavalo', kwami: 'Kaalki', color: '#92400e', symbol: '⌑' },
  { slug: 'coelho', id: 'rabbit', name: 'Coelho', kwami: 'Fluff', color: '#a78bfa', symbol: '◉' },
  { slug: 'rato', id: 'mouse', name: 'Rato', kwami: 'Mullo', color: '#9ca3af', symbol: '⋈' },
  { slug: 'boi', id: 'ox', name: 'Boi', kwami: 'Stompp', color: '#7c5cfc', symbol: '⬢' },
  { slug: 'tigre', id: 'tiger', name: 'Tigre', kwami: 'Roaar', color: '#f97316', symbol: '✹' },
  { slug: 'porco', id: 'pig', name: 'Porco', kwami: 'Daizzi', color: '#f4a6b8', symbol: '♡' },
  { slug: 'cao', id: 'dog', name: 'Cão', kwami: 'Barkk', color: '#d4a373', symbol: '⌕' },
  { slug: 'galo', id: 'rooster', name: 'Galo', kwami: 'Orikko', color: '#eab308', symbol: '✧' },
  { slug: 'cabra', id: 'goat', name: 'Cabra', kwami: 'Ziggy', color: '#d6a64f', symbol: '⌘' },
  { slug: 'macaco', id: 'monkey', name: 'Macaco', kwami: 'Xuppu', color: '#b7794a', symbol: '☼' }
];
const MIRACULOUS_BY_SLUG = new Map(MIRACULOUS.map(x => [x.slug, x]));
const MIRACULOUS_BY_ID = new Map(MIRACULOUS.map(x => [x.id, x]));
const slugFromDb = id => MIRACULOUS_BY_ID.get(String(id))?.slug || String(id || '');
const dbIdFromSlug = slug => MIRACULOUS_BY_SLUG.get(String(slug))?.id || String(slug || '');
const KWAMI_BY_SLUG = Object.fromEntries(MIRACULOUS.map(x => [x.slug, x.kwami]));

const GAME_CATALOG = [
  ['mira-mangos','MiraMangos','Missões cooperativas, reuniões e votação.'],
  ['quiz-dos-kwamis','Quiz dos Kwamis','Perguntas rápidas com pontuação por resposta.'],
  ['memoria-miraculous','Memória Miraculous','Encontre pares em turnos sincronizados.'],
  ['portal-dos-enigmas','Portal dos Enigmas','Resolva enigmas em equipe.'],
  ['corrida-dos-kwamis','Corrida dos Kwamis','Corrida por turnos até a linha de chegada.'],
  ['caca-aos-fragmentos','Caça aos Fragmentos','Colete fragmentos antes dos outros jogadores.']
].map(([slug, title, description]) => ({ slug, title, description, min_players: 2, max_players: 8 }));
const GAME_BY_SLUG = new Map(GAME_CATALOG.map(g => [g.slug, g]));

// Etiquetas oficiais do perfil: apenas a equipe autorizada pode atribuí-las.
// Elas não concedem permissões de backend; cargos continuam sendo verificados separadamente.
const PROFILE_LABELS = [
  { key: 'app_admin', name: 'ADM do app', symbol: '✦', color: '#71d8f6', description: 'Equipe administrativa do MiraFriends' },
  { key: 'influencer', name: 'Influencer', symbol: '◈', color: '#bd9aff', description: 'Criador(a) de conteúdo reconhecido(a) pela equipe' },
  { key: 'famous', name: 'Famoso', symbol: '★', color: '#f6cd78', description: 'Personalidade pública reconhecida pela equipe' },
  { key: 'app_creator', name: 'Criador do app', symbol: '✧', color: '#ff9fc8', description: 'Criador(a) do aplicativo MiraFriends' }
];
const PROFILE_LABEL_BY_KEY = new Map(PROFILE_LABELS.map(label => [label.key, label]));

function passwordHash(password, saltBase64 = null) {
  const salt = saltBase64 ? Buffer.from(saltBase64, 'base64') : crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, 64, SCRYPT_OPTIONS);
  return { salt: salt.toString('base64'), hash: hash.toString('base64') };
}
function verifyPassword(password, saltBase64, expectedBase64) {
  try {
    const actual = Buffer.from(passwordHash(password, saltBase64).hash, 'base64');
    const expected = Buffer.from(expectedBase64, 'base64');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch { return false; }
}
function base64url(value) { return Buffer.from(value).toString('base64url'); }
function signToken(user, extraClaims = {}, ttlSeconds = TOKEN_TTL_SECONDS) {
  const now = Math.floor(Date.now() / 1000);
  const head = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = base64url(JSON.stringify({ sub: String(user.id), username: user.username, role: user.role, iat: now, exp: now + ttlSeconds, ...extraClaims }));
  const data = `${head}.${body}`;
  return `${data}.${crypto.createHmac('sha256', JWT_SECRET).update(data).digest('base64url')}`;
}
function verifyToken(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('Token inválido.');
  const data = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', JWT_SECRET).update(data).digest();
  const received = Buffer.from(parts[2], 'base64url');
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) throw new Error('Token inválido.');
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) throw new Error('Token expirado.');
  return payload;
}
function publicUser(row) {
  if (!row) return null;
  const login = String(row.username || '');
  const display = String(row.nickname || row.username || 'Portador');
  return {
    id: Number(row.id), username: display, nickname: display, login_username: login,
    role: row.role === 'creator' ? 'owner' : (row.role || 'user'), creator_badge: Boolean(row.creator_badge), label: row.creator_badge ? 'Criador' : null,
    verified: Boolean(row.verified), must_change_password: Boolean(row.must_change_password),
    bio: row.bio || '', avatar_url: row.avatar_url || null, banner_url: row.banner_url || null, avatar_media_type: row.avatar_media_type || 'image', banner_media_type: row.banner_media_type || 'image',
    miraculous: row.miraculous || null, custom_miraculous_id: row.custom_miraculous_id || null,
    profile_visibility: row.profile_visibility || 'public', created_at: row.created_at
  };
}
async function labelsForRecords(records, idField = 'id') {
  if (!records?.length) return records || [];
  const ids = [...new Set(records.map(row => Number(row[idField])).filter(Number.isSafeInteger))];
  if (!ids.length) return records.map(row => ({ ...row, labels: [] }));
  const found = await q(`SELECT user_id,label_key,created_at FROM mf_user_labels
    WHERE user_id = ANY($1::bigint[]) ORDER BY created_at ASC,label_key ASC`, [ids]);
  const grouped = new Map();
  for (const row of found.rows) {
    const definition = PROFILE_LABEL_BY_KEY.get(row.label_key);
    if (!definition) continue;
    const key = String(Number(row.user_id));
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push({ ...definition, assigned_at: row.created_at });
  }
  return records.map(row => ({ ...row, labels: grouped.get(String(Number(row[idField]))) || [] }));
}
async function publicUsers(rows) {
  const enriched = await labelsForRecords(rows);
  return enriched.map(row => ({ ...publicUser(row), labels: row.labels || [] }));
}
async function userForClient(row) {
  let user = publicUser(row);
  if (!user) return null;
  [user] = await labelsForRecords([user]);
  if (user?.custom_miraculous_id) {
    const r = await q('SELECT * FROM mf_miraculous WHERE id=$1 AND is_custom=TRUE', [user.custom_miraculous_id]);
    if (r.rowCount) user.custom_miraculous = mapCustomMiraculous(r.rows[0]);
  }
  return user;
}
function mapCustomMiraculous(row) {
  if (!row) return null;
  return { id: row.id, name: row.name, kwami_name: row.kwami_name || 'Kwami', sigil: row.symbol || '✧', accent_color: row.color || '#9b8cff', symbol: row.symbol || '✧', color: row.color || '#9b8cff' };
}
function authTokenFromRequest(req) {
  const header = req.headers.authorization || '';
  return header.startsWith('Bearer ') ? header.slice(7) : String(req.headers['x-auth-token'] || '');
}
async function authenticate(req, res, next) {
  try {
    const token = authTokenFromRequest(req);
    if (!token) return res.status(401).json({ error: 'Autenticação necessária.' });
    let payload;
    try { payload = verifyToken(token); } catch { return res.status(401).json({ error: 'Sessão inválida ou expirada.' }); }
    if (payload.miradm_session === true) {
      const allowedForMiraDM = req.path.startsWith('/api/admin/') || ['/api/me', '/api/auth/me', '/api/auth/session'].includes(req.path);
      if (!allowedForMiraDM) return res.status(403).json({ error: 'Esta sessão é exclusiva da central administrativa MiraDM.' });
    }
    let result = await q('SELECT * FROM mf_users WHERE id=$1', [payload.sub]);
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
    // Elevação limitada ao JWT temporário do MiraDM; nunca altera mf_users nem o cargo no app principal.
    if (payload.miradm_session === true && payload.miradm_owner_override === true && isConfiguredMiradmOwner(req.user)) {
      req.user = { ...req.user, role: 'owner' };
    }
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
    if (req.user.must_change_password && req.path !== '/api/auth/change-password') {
      return res.status(428).json({ error: 'Troque a senha inicial antes de continuar.', must_change_password: true });
    }
    return next();
  } catch (error) { return next(error); }
}
const isStaff = user => !!user && ['owner', 'admin', 'moderator', 'analyst', 'creator'].includes(user.role);
const requireStaff = (req, res, next) => isStaff(req.user) ? next() : res.status(403).json({ error: 'Acesso restrito à equipe administrativa.' });
const isConfiguredMiradmOwner = user => !!MIRADM_ADMIN_USERNAME && !!user && String(user.username || '').toLowerCase() === MIRADM_ADMIN_USERNAME;
const requireMiradmStaff = (req, res, next) => (isStaff(req.user) || isConfiguredMiradmOwner(req.user)) ? next() : res.status(403).json({ error: 'Esta conta não está autorizada para a Central MiraDM.' });
const requireAdmin = (req, res, next) => isAdmin(req.user) ? next() : res.status(403).json({ error: 'Acesso restrito à equipe administrativa.' });
const requireModerator = (req, res, next) => (req.user && ['owner','admin','moderator','creator'].includes(req.user.role)) ? next() : res.status(403).json({ error: 'Seu cargo não permite moderar a comunidade.' });
const requireOwner = (req, res, next) => (req.user && ['owner','creator'].includes(req.user.role)) ? next() : res.status(403).json({ error: 'Ação exclusiva do proprietário.' });
const requireCreator = (req, res, next) => isCreator(req.user) ? next() : res.status(403).json({ error: 'Ação exclusiva do Criador.' });
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false, message: { error: 'Muitas tentativas. Tente novamente mais tarde.' } });
const backupLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, message: { error: 'Limite de operações de backup atingido. Tente novamente mais tarde.' } });
const reportLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 12, standardHeaders: true, legacyHeaders: false, message: { error: 'Limite de denúncias por hora atingido.' } });
const pushLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: true, legacyHeaders: false, message: { error: 'Muitas operações de notificação. Tente novamente mais tarde.' } });
const miradmSessionLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Muitas aberturas da Central MiraDM. Tente novamente mais tarde.' } });

async function saveProfileMedia(dataUrl, ownerId, visibility = 'public', maxBytes = 4 * 1024 * 1024) {
  let parsed = parseDataUrl(dataUrl, maxBytes);
  if (!parsed) return null;
  if (!parsed.mime.startsWith('image/') && !parsed.mime.startsWith('video/')) {
    throw Object.assign(new Error('Avatar e banner aceitam somente imagens, GIFs ou vídeos.'), { status:415 });
  }
  if (parsed.mime.startsWith('video/')) {
    const silent = await stripAudioAndTranscodeVideo(parsed.buffer, parsed.mime, {
      ffmpegPath: process.env.FFMPEG_PATH || undefined,
      maxBytes
    });
    parsed = { mime:'video/mp4', buffer:silent };
  }
  const id = crypto.randomUUID();
  await q('INSERT INTO mf_media(id,owner_id,mime_type,file_data,visibility) VALUES($1,$2,$3,$4,$5)', [id, ownerId, parsed.mime, parsed.buffer, visibility]);
  return { id, url: `/api/media/${id}`, mime_type: parsed.mime };
}
async function saveMedia(dataUrl, ownerId, visibility = 'public', maxBytes) {
  const parsed = parseDataUrl(dataUrl, maxBytes);
  if (!parsed) return null;
  const id = crypto.randomUUID();
  await q('INSERT INTO mf_media(id,owner_id,mime_type,file_data,visibility) VALUES($1,$2,$3,$4,$5)', [id, ownerId, parsed.mime, parsed.buffer, visibility]);
  return { id, url: `/api/media/${id}`, mime_type: parsed.mime };
}
async function notifyUser(userId, type, payload = {}, actorId = null) {
  if (!userId) return null;
  let notification;
  try {
    const saved = await q('INSERT INTO mf_notifications(user_id,actor_id,notification_type,payload) VALUES($1,$2,$3,$4::jsonb) RETURNING *', [userId, actorId, type, JSON.stringify(payload)]);
    notification = saved.rows[0];
  } catch (error) {
    console.warn(`[notifications] não foi possível gravar ${type} para user:${userId}:`, error.message);
    return null;
  }
  if (!notification) return null;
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
function visibilityClause(alias, viewerParam = '$1') {
  return `(${alias}.user_id=${viewerParam} OR ${alias}.visibility='public' OR (${alias}.visibility='followers' AND EXISTS (SELECT 1 FROM mf_follows f WHERE f.follower_id=${viewerParam} AND f.followed_id=${alias}.user_id)))`;
}
async function userStats(userId) {
  const r = await q(`SELECT
    (SELECT COUNT(*)::int FROM mf_posts WHERE user_id=$1 AND visibility<>'private') AS posts_count,
    (SELECT COUNT(*)::int FROM mf_follows WHERE followed_id=$1) AS followers_count,
    (SELECT COUNT(*)::int FROM mf_follows WHERE follower_id=$1) AS following_count`, [userId]);
  return r.rows[0] || { posts_count: 0, followers_count: 0, following_count: 0 };
}
async function getPostList(viewerId, ownerId = null, limit = 40, offset = 0) {
  const ownerFilter = ownerId ? 'AND p.user_id=$4' : '';
  const params = ownerId ? [viewerId, limit, offset, ownerId] : [viewerId, limit, offset];
  const r = await q(`SELECT p.id,p.user_id,p.body,p.media_url,p.media_type,p.post_type,p.visibility,p.created_at,
      u.nickname AS username,u.avatar_url,u.avatar_media_type,u.banner_media_type,u.verified,u.miraculous,
      (SELECT COUNT(*)::int FROM mf_post_reactions pr WHERE pr.post_id=p.id) AS likes_count,
      (SELECT COUNT(*)::int FROM mf_post_comments pc WHERE pc.post_id=p.id) AS comments_count,
      EXISTS(SELECT 1 FROM mf_post_reactions pr WHERE pr.post_id=p.id AND pr.user_id=$1) AS liked_by_me
    FROM mf_posts p JOIN mf_users u ON u.id=p.user_id
    WHERE ${visibilityClause('p', '$1')}
      AND (u.profile_visibility='public' OR u.id=$1
        OR (u.profile_visibility='followers' AND EXISTS(SELECT 1 FROM mf_follows pf WHERE pf.follower_id=$1 AND pf.followed_id=u.id))
        OR (u.profile_visibility='private' AND EXISTS(SELECT 1 FROM mf_users viewer WHERE viewer.id=$1 AND viewer.role IN ('creator','owner','admin'))))
      ${ownerFilter}
    ORDER BY p.created_at DESC LIMIT $2 OFFSET $3`, params);
  return labelsForRecords(r.rows, 'user_id');
}
async function getConversationBundle(conversationId, userId) {
  const head = await q(`SELECT c.*,p.user_id FROM mf_conversations c
    JOIN mf_conversation_participants p ON p.conversation_id=c.id
    WHERE c.id=$1 AND p.user_id=$2`, [conversationId, userId]);
  if (!head.rowCount) return null;
  const otherId = Number(head.rows[0].user_low_id) === Number(userId) ? head.rows[0].user_high_id : head.rows[0].user_low_id;
  const other = await q('SELECT id,username,nickname,avatar_url FROM mf_users WHERE id=$1', [otherId]);
  const messages = await q(`SELECT m.id,m.sender_id,m.recipient_id,CASE WHEN m.deleted_at IS NOT NULL THEN 'Mensagem apagada' ELSE m.body END AS body,CASE WHEN m.deleted_at IS NOT NULL THEN NULL ELSE m.media_url END AS media_url,CASE WHEN m.deleted_at IS NOT NULL THEN 'none' ELSE m.media_type END AS media_type,m.read_at,m.created_at,m.edited_at,m.deleted_at,
      CASE WHEN m.deleted_at IS NULL AND (m.media_id IS NOT NULL OR m.media_url IS NOT NULL) THEN 1 ELSE 0 END AS has_media
    FROM mf_messages m LEFT JOIN mf_message_hidden_for h ON h.message_id=m.id AND h.user_id=$2
    WHERE m.conversation_id=$1 AND h.message_id IS NULL ORDER BY m.created_at ASC,m.id ASC LIMIT 500`, [conversationId,userId]);
  await q('UPDATE mf_conversation_participants SET last_read_at=NOW() WHERE conversation_id=$1 AND user_id=$2', [conversationId, userId]);
  await q('UPDATE mf_messages SET read_at=NOW() WHERE conversation_id=$1 AND recipient_id=$2 AND read_at IS NULL', [conversationId, userId]);
  return { conversation: head.rows[0], other: other.rows[0] || null, messages: messages.rows };
}
function conversationResponse(bundle) {
  return bundle ? {
    id: Number(bundle.conversation.id), other_user_id: Number(bundle.other?.id),
    other_username: bundle.other?.nickname || bundle.other?.username || 'Portador',
    other_avatar_url: bundle.other?.avatar_url || null
  } : null;
}
async function addConversationEvent(conversationId, eventType, payload = {}) {
  io.to(`conversation:${conversationId}`).emit(eventType, payload);
}
const typingThrottle = new Map();
const ONLINE_TASKS = ['align-crystals','repair-lantern','sort-runes','tune-portal','restore-map','charge-compass','decode-symbols','calibrate-orb'];
const ONLINE_SYMBOLS = ['kwami-star','kwami-moon','kwami-leaf','kwami-flame','kwami-wave','kwami-cloud'];
const ONLINE_QUIZ_QUESTIONS = [
  { prompt:'Qual Miraculous está associado à criação?', choices:['Joaninha','Gato','Raposa'], answer:0 },
  { prompt:'Qual é o nome do Kwami da Borboleta?', choices:['Tikki','Nooroo','Plagg'], answer:1 },
  { prompt:'Qual atitude ajuda a proteger uma conta?', choices:['Compartilhar senha','Usar uma senha forte','Repetir a mesma senha'], answer:1 },
  { prompt:'O que fazer ao receber conteúdo desconfortável?', choices:['Bloquear e denunciar','Compartilhar com todos','Enviar dados pessoais'], answer:0 },
  { prompt:'Qual valor torna uma equipe mais forte?', choices:['Cooperação','Desrespeito','Segredo obrigatório'], answer:0 }
];
const ONLINE_PUZZLES = [
  { clue:'Tenho páginas, mas não sou livro. Guardo lembranças e posso ser aberto. O que sou?', answer:'album', hint:'É um objeto que reúne fotos.' },
  { clue:'Quanto mais compartilho, mais cresço; quando escondo, diminuo. O que sou?', answer:'conhecimento', hint:'Está relacionado ao que aprendemos.' },
  { clue:'Tenho chaves, mas não abro portas. Posso guardar melodias. O que sou?', answer:'piano', hint:'É um instrumento musical.' }
];
function shuffle(items) {
  const copy = [...items];
  for (let i=copy.length-1;i>0;i--) { const j=crypto.randomInt(i+1); [copy[i],copy[j]]=[copy[j],copy[i]]; }
  return copy;
}
function initialGameState(gameId, playerIds) {
  const ids = playerIds.map(Number);
  if (gameId === 'mira-mangos') {
    const saboteur = ids[crypto.randomInt(ids.length)];
    const roles = Object.fromEntries(ids.map(id => [String(id), id===saboteur ? 'saboteur' : 'guardian']));
    const tasksByUser = {};
    for (const id of ids) tasksByUser[String(id)] = roles[String(id)]==='guardian' ? shuffle(ONLINE_TASKS).slice(0,3) : [];
    return { phase:'tasks', roles, tasks_by_user:tasksByUser, completed_by_user:{}, votes:{}, eliminated:[], tasks_completed:0, tasks_goal:Math.max(1,(ids.length-1)*3), meetings:0, last_event:'As missões começaram. Descubram o sabotador!', started_at:nowIso() };
  }
  if (gameId === 'quiz-dos-kwamis') return { phase:'questions', question_index:0, questions:ONLINE_QUIZ_QUESTIONS.map(q=>({...q})), answers:{}, scores:Object.fromEntries(ids.map(id=>[String(id),0])) };
  if (gameId === 'memoria-miraculous') {
    const cards = shuffle([...ONLINE_SYMBOLS,...ONLINE_SYMBOLS]).map((symbol,i)=>({id:`card-${i+1}`,symbol}));
    return { phase:'playing', board:cards, matched:[], revealed:[], current_user_id:ids[0], turn_index:0, player_order:ids };
  }
  if (gameId === 'portal-dos-enigmas') return { phase:'playing', puzzles:ONLINE_PUZZLES.map(p=>({...p})), puzzle_index:0, solved:0, attempts_left:3, last_hint:'' };
  if (gameId === 'corrida-dos-kwamis') return { phase:'playing', player_order:ids, current_turn_user_id:ids[0], progress:Object.fromEntries(ids.map(id=>[String(id),0])), finish_line:20, winner:null };
  if (gameId === 'caca-aos-fragmentos') return { phase:'playing', player_order:ids, current_turn_user_id:ids[0], target:4, fragments:shuffle(Array.from({length:Math.max(12,ids.length*4)},(_,i)=>({id:`fragment-${i+1}`,symbol:ONLINE_SYMBOLS[i%ONLINE_SYMBOLS.length],claimed_by:null}))) };
  return { phase:'playing', actions:[] };
}
function gameStateForPlayer(gameId, rawState, viewerId, players) {
  const state = safeJson(rawState, {});
  const view = {...state};
  if (gameId === 'mira-mangos') {
    const id = String(viewerId);
    view.my_role = state.roles?.[id] || 'guardian';
    view.my_tasks = state.tasks_by_user?.[id] || [];
    view.my_completed_tasks = state.completed_by_user?.[id] || [];
    view.voted_by_me = Object.prototype.hasOwnProperty.call(state.votes || {}, id);
    delete view.roles; delete view.tasks_by_user; delete view.completed_by_user; delete view.votes;
    view.eliminated = state.eliminated || [];
  } else if (gameId === 'quiz-dos-kwamis') {
    view.answered_by_me = Object.prototype.hasOwnProperty.call(state.answers || {}, String(viewerId));
    view.questions = (state.questions || []).map(({answer, ...q})=>q);
    delete view.answers; delete view.scores;
  } else if (gameId === 'memoria-miraculous') {
    const visible = new Set([...(state.matched || []), ...(state.revealed || [])]);
    view.board = (state.board || []).map(card=>({id:card.id,symbol:visible.has(card.id)?card.symbol:null}));
  } else if (gameId === 'portal-dos-enigmas') {
    view.puzzles = (state.puzzles || []).map(({answer, hint, ...p})=>p);
  }
  view.winner = state.winner || view.winner || null;
  return view;
}
function publicGameState(gameId, rawState) {
  const state = safeJson(rawState, {});
  const view = {...state};
  if (gameId === 'mira-mangos') { delete view.roles; delete view.tasks_by_user; delete view.completed_by_user; delete view.votes; }
  if (gameId === 'quiz-dos-kwamis') { view.questions=(state.questions||[]).map(({answer,...q})=>q); delete view.answers; delete view.scores; }
  if (gameId === 'memoria-miraculous') {
    const visible=new Set([...(state.matched||[]),...(state.revealed||[])]);
    view.board=(state.board||[]).map(card=>({id:card.id,symbol:visible.has(card.id)?card.symbol:null}));
  }
  if (gameId === 'portal-dos-enigmas') view.puzzles=(state.puzzles||[]).map(({answer,hint,...p})=>p);
  return view;
}
function advanceTurn(state) {
  const order = state.player_order || [];
  if (!order.length) return;
  const index = Math.max(0,order.indexOf(Number(state.current_user_id ?? state.current_turn_user_id)));
  const next = order[(index+1)%order.length];
  if (Object.prototype.hasOwnProperty.call(state,'current_user_id')) state.current_user_id=next;
  if (Object.prototype.hasOwnProperty.call(state,'current_turn_user_id')) state.current_turn_user_id=next;
}
function applyGameAction(gameId, state, action, userId, playerIds, playerNames) {
  const id=String(userId), type=String(action.type||'');
  const fail=(message)=>({error:message});
  if (gameId === 'mira-mangos') {
    const role=state.roles?.[id] || 'guardian';
    if (state.phase==='finished') return fail('A partida já terminou.');
    if (type==='complete_task') {
      if (state.phase!=='tasks'||role!=='guardian') return fail('Somente Guardiões podem concluir missões nesta fase.');
      const task=clean(action.task_id,60), assigned=state.tasks_by_user?.[id]||[], done=state.completed_by_user?.[id]||[];
      if (!assigned.includes(task)||done.includes(task)) return fail('Esta missão não está disponível para você.');
      state.completed_by_user[id]=[...done,task]; state.tasks_completed=(state.tasks_completed||0)+1;
      state.last_event='Uma missão foi concluída.';
      if (state.tasks_completed>=state.tasks_goal) { state.phase='finished'; state.winner='Guardiões'; state.last_event='Os Guardiões concluíram todas as missões!'; }
    } else if (type==='sabotage'||type==='call_meeting') {
      if (state.phase!=='tasks'||(type==='sabotage'&&role!=='saboteur')||(state.meetings||0)>=3) return fail('Não é possível convocar uma reunião agora.');
      state.phase='meeting'; state.meetings=(state.meetings||0)+1; state.votes={}; state.last_event=type==='sabotage'?'Uma sabotagem provocou uma reunião.':'Uma reunião foi convocada.';
    } else if (type==='vote') {
      if (state.phase!=='meeting'||state.eliminated?.includes(Number(userId))) return fail('A votação não está disponível.');
      const target=action.target_id==='skip'?'skip':String(action.target_id||'');
      if (target!=='skip'&&!playerIds.map(String).includes(target)) return fail('Voto inválido.');
      if (state.votes[id]) return fail('Seu voto já foi registrado.');
      state.votes[id]=target;
      const active=playerIds.filter(pid=>!(state.eliminated||[]).includes(Number(pid))).map(String);
      if (active.every(pid=>state.votes[pid])) {
        const totals={}; for (const vote of Object.values(state.votes)) if (vote!=='skip') totals[vote]=(totals[vote]||0)+1;
        const sorted=Object.entries(totals).sort((a,b)=>b[1]-a[1]);
        if (sorted.length&&(!sorted[1]||sorted[0][1]>sorted[1][1])) {
          const eliminated=Number(sorted[0][0]); state.eliminated=[...(state.eliminated||[]),eliminated];
          if (state.roles[String(eliminated)]==='saboteur') { state.phase='finished'; state.winner='Guardiões'; }
        }
        if (state.phase!=='finished') {
          const saboteurAlive=playerIds.some(pid=>state.roles[String(pid)]==='saboteur'&&!(state.eliminated||[]).includes(Number(pid)));
          if (!saboteurAlive) { state.phase='finished'; state.winner='Guardiões'; }
          else if ((state.meetings||0)>=3) { state.phase='finished'; state.winner='Sabotador'; }
          else { state.phase='tasks'; state.votes={}; state.last_event='A reunião terminou. As missões continuam.'; }
        }
      }
    } else return fail('Ação desconhecida para MiraMangos.');
    return {state, finished:state.phase==='finished'};
  }
  if (gameId === 'quiz-dos-kwamis') {
    if (type!=='answer'||state.phase==='finished') return fail('Ação inválida para esta etapa do Quiz.');
    const question=state.questions?.[state.question_index], option=Number(action.option);
    if (!question||!Number.isInteger(option)||option<0||option>=question.choices.length) return fail('Resposta inválida.');
    if (state.answers[id]) return fail('Você já respondeu esta pergunta.');
    const correct=option===question.answer; state.answers[id]={option,correct};
    if (correct) state.scores[id]=(state.scores[id]||0)+1;
    if (playerIds.every(pid=>state.answers[String(pid)])) {
      state.question_index++;
      state.answers={};
      if (state.question_index>=state.questions.length) {
        state.phase='finished';
        const top=Object.entries(state.scores).sort((a,b)=>b[1]-a[1])[0];
        state.winner=top?`${playerNames[String(top[0])]||'Jogador'} (${top[1]} pontos)`:'Quiz concluído';
      }
    }
    return {state,finished:state.phase==='finished',score:correct?1:0};
  }
  if (gameId === 'memoria-miraculous') {
    if (type!=='flip'||state.phase==='finished') return fail('Ação inválida para Memória Miraculous.');
    if (Number(state.current_user_id)!==Number(userId)) return fail('Ainda não é sua vez.');
    const cardId=clean(action.card_id,40), card=(state.board||[]).find(c=>c.id===cardId);
    if (!card||(state.matched||[]).includes(cardId)) return fail('Carta indisponível.');
    if ((state.revealed||[]).length>=2) state.revealed=[];
    if ((state.revealed||[]).includes(cardId)) return fail('Esta carta já está revelada.');
    state.revealed=[...(state.revealed||[]),cardId];
    if (state.revealed.length===2) {
      const pair=state.revealed.map(cid=>state.board.find(c=>c.id===cid));
      if (pair[0]?.symbol===pair[1]?.symbol) {
        state.matched=[...(state.matched||[]),...state.revealed]; state.revealed=[];
        if (state.matched.length===state.board.length) { state.phase='finished'; state.winner=playerNames[id]||'Jogador'; }
      } else advanceTurn(state);
    }
    return {state,finished:state.phase==='finished'};
  }
  if (gameId === 'portal-dos-enigmas') {
    if (type!=='solve'||state.phase==='finished') return fail('Ação inválida para o Portal dos Enigmas.');
    const puzzle=state.puzzles?.[state.puzzle_index]; if(!puzzle) return fail('Não há mais enigmas.');
    const answer=clean(action.answer,80).normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    const expected=puzzle.answer.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
    if (answer===expected) {
      state.solved++; state.puzzle_index++; state.attempts_left=3; state.last_hint='Resposta correta!';
      if (state.puzzle_index>=state.puzzles.length) { state.phase='finished'; state.winner='Equipe'; }
    } else {
      state.attempts_left--; state.last_hint=puzzle.hint;
      if (state.attempts_left<=0) { state.puzzle_index++; state.attempts_left=3; state.last_hint='O enigma foi pulado. Tentem o próximo.'; if(state.puzzle_index>=state.puzzles.length){state.phase='finished';state.winner='Equipe';} }
    }
    return {state,finished:state.phase==='finished'};
  }
  if (gameId === 'corrida-dos-kwamis') {
    if (type!=='advance'||state.phase==='finished') return fail('Ação inválida para a Corrida dos Kwamis.');
    if (Number(state.current_turn_user_id)!==Number(userId)) return fail('Ainda não é sua vez.');
    state.progress[id]=(state.progress[id]||0)+crypto.randomInt(1,4);
    if (state.progress[id]>=state.finish_line) { state.phase='finished'; state.winner=playerNames[id]||'Jogador'; }
    else advanceTurn(state);
    return {state,finished:state.phase==='finished'};
  }
  if (gameId === 'caca-aos-fragmentos') {
    if (type!=='collect'||state.phase==='finished') return fail('Ação inválida para Caça aos Fragmentos.');
    if (Number(state.current_turn_user_id)!==Number(userId)) return fail('Ainda não é sua vez.');
    const fragment=state.fragments.find(f=>f.id===clean(action.fragment_id,40));
    if (!fragment||fragment.claimed_by) return fail('Este fragmento já foi coletado ou não existe.');
    fragment.claimed_by=Number(userId);
    const count=state.fragments.filter(f=>Number(f.claimed_by)===Number(userId)).length;
    if (count>=state.target) { state.phase='finished'; state.winner=playerNames[id]||'Jogador'; }
    else advanceTurn(state);
    return {state,finished:state.phase==='finished'};
  }
  return fail('Este jogo ainda não possui regras online implementadas no cliente atual.');
}

async function getRoomBundle(code, viewerId) {
  const result = await q('SELECT * FROM mf_game_rooms WHERE room_code=$1', [String(code).toUpperCase()]);
  if (!result.rowCount) return null;
  const room = result.rows[0];
  const players = await q(`SELECT p.user_id,p.ready,p.score,p.joined_at,u.nickname AS username,u.avatar_url
    FROM mf_game_room_players p JOIN mf_users u ON u.id=p.user_id WHERE p.room_id=$1 ORDER BY p.joined_at`, [room.id]);
  const myMember = players.rows.some(p => Number(p.user_id) === Number(viewerId));
  if (room.visibility === 'private' && !myMember) return { forbidden: true };
  const game = GAME_BY_SLUG.get(room.game_id);
  return {
    room: { id: Number(room.id), code: room.room_code, room_code: room.room_code, game_id: room.game_id,
      game_title: game?.title || room.game_id, host_user_id: Number(room.host_user_id), max_players: room.max_players,
      visibility: room.visibility, status: room.status, version: room.version, created_at: room.created_at, updated_at: room.updated_at },
    players: players.rows.map(p => ({ user_id: Number(p.user_id), username: p.username, avatar_url: p.avatar_url, ready: p.ready, score: p.score, status:(room.state?.eliminated||[]).includes(Number(p.user_id))?'eliminated':'active' })),
    state: gameStateForPlayer(room.game_id, room.state || {}, viewerId, players.rows), self: { user_id: Number(viewerId), is_host: Number(room.host_user_id) === Number(viewerId), joined: myMember }
  };
}
async function emitRoomUpdate(code) {
  const base = await q('SELECT id,room_code,game_id,host_user_id,max_players,visibility,status,version,state FROM mf_game_rooms WHERE room_code=$1', [code]);
  if (!base.rowCount) return;
  const room = base.rows[0];
  const players = await q('SELECT p.user_id,p.ready,p.score,u.nickname AS username,u.avatar_url FROM mf_game_room_players p JOIN mf_users u ON u.id=p.user_id WHERE p.room_id=$1 ORDER BY p.joined_at', [room.id]);
  const payload = { id: Number(room.id), code: room.room_code, game_id: room.game_id, host_user_id: Number(room.host_user_id), max_players: room.max_players,
    visibility: room.visibility, status: room.status, version: room.version, state: publicGameState(room.game_id, room.state), players: players.rows.map(p => ({ user_id: Number(p.user_id), username: p.username, avatar_url: p.avatar_url, ready: p.ready, score: p.score, status:(room.state?.eliminated||[]).includes(Number(p.user_id))?'eliminated':'active' })) };
  io.to(`game:${room.room_code}`).emit('game:room:update', payload);
  for (const player of players.rows) {
    const bundle = await getRoomBundle(room.room_code, player.user_id);
    if (bundle && !bundle.forbidden) io.to(`user:${player.user_id}`).emit('game:room:private', { code:room.room_code, state:bundle.state, self:bundle.self });
  }
}
async function recordGameEvent(roomId, actorId, eventType, payload = {}) {
  const result = await q('INSERT INTO mf_game_room_events(room_id,actor_id,event_type,payload) VALUES($1,$2,$3,$4::jsonb) RETURNING *', [roomId, actorId, eventType, JSON.stringify(payload)]);
  return result.rows[0];
}

// -----------------------------------------------------------------------------
// Health, root and version
// -----------------------------------------------------------------------------
app.get('/', (_req, res) => res.json({ name: 'MiraFriends Server', version: API_VERSION, status: 'online', base_url: process.env.PUBLIC_BASE_URL || 'https://mirafriends-big-update.onrender.com', health: '/health' }));
app.get('/health', asyncRoute(async (_req, res) => {
  const result = await q('SELECT NOW() AS database_time');
  res.json({ ok: true, status: 'online', service: 'MiraFriends Server', version: API_VERSION, database: 'connected', database_connected: true, database_time: result.rows[0].database_time,
    features: ['auth-username-only','profiles','feed','stories-24h','videos','posts-edit-delete','comments-edit-delete','messages-edit-delete','messages-private-media-image-gif-video-audio','account-backup-api','follow-requests','notifications','web-push','presence-heartbeat','kwamis','miraculous','voice-video-signaling','online-games','events','official-accounts-api','moderation-review','profile-labels','miradm-silent-session-from-main-app','miradm-admin-scoped-session'] , push_configured:vapidReady });
}));
app.get('/healthz', (_req, res) => res.json({ ok: true, version: API_VERSION }));
app.get('/api/version', (_req, res) => res.json({ version: API_VERSION, api_version: API_VERSION }));

// -----------------------------------------------------------------------------
// Authentication (same scrypt and JWT format used by the current 3.0.0 server)
// -----------------------------------------------------------------------------
const registerHandler = asyncRoute(async (req, res) => {
  const username = clean(req.body.username, 20).toLowerCase();
  const nickname = clean(req.body.nickname || req.body.display_name || username, 50);
  const password = String(req.body.password || '');
  if (!/^[a-z0-9_.-]{3,20}$/.test(username)) return res.status(400).json({ error: 'Nome de usuário inválido. Use 3 a 20 caracteres: letras, números, ponto, hífen ou underline.' });
  if (password.length < 8 || password.length > 128) return res.status(400).json({ error: 'A senha precisa ter entre 8 e 128 caracteres.' });
  if (!nickname) return res.status(400).json({ error: 'Informe um apelido.' });
  const credentials = passwordHash(password);
  try {
    const result = await q(`INSERT INTO mf_users(username,nickname,password_hash,password_salt)
      VALUES($1,$2,$3,$4) RETURNING *`, [username, nickname, credentials.hash, credentials.salt]);
    const user = await userForClient(result.rows[0]);
    return res.status(201).json({ token: signToken(result.rows[0]), user, account: user });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Este nome de usuário já está em uso.' });
    throw error;
  }
});
const loginHandler = asyncRoute(async (req, res) => {
  const username = clean(req.body.username || req.body.login_username, 20).toLowerCase();
  const password = String(req.body.password || '');
  if (!/^[a-z0-9_.-]{3,20}$/.test(username)) return res.status(400).json({ error: 'Informe seu nome de usuário (3 a 20 caracteres).' });
  let result = await q('SELECT * FROM mf_users WHERE LOWER(username)=LOWER($1) LIMIT 1', [username]);
  let user = result.rows[0];
  if (!user || !verifyPassword(password, user.password_salt, user.password_hash)) return res.status(401).json({ error: 'Usuário ou senha incorretos.' });
  if (!user.is_active) {
    const until = user.suspended_until ? new Date(user.suspended_until).getTime() : 0;
    if (until && until <= Date.now()) {
      await q(`UPDATE mf_users SET is_active=TRUE,suspended_until=NULL,suspension_reason='',suspension_source=NULL,updated_at=NOW() WHERE id=$1`, [user.id]);
      result = await q('SELECT * FROM mf_users WHERE id=$1', [user.id]); user = result.rows[0];
    } else return res.status(403).json({ error: user.suspension_reason || 'Conta suspensa pela moderação.', suspended: true, suspended_until: user.suspended_until });
  }
  const safe = await userForClient(user);
  return res.json({ token: signToken(user), user: safe, account: safe, must_change_password: Boolean(user.must_change_password) });
});
app.post(['/api/auth/register', '/api/register'], authLimiter, registerHandler);
app.post(['/api/auth/login', '/api/login'], authLimiter, loginHandler);
app.get(['/api/auth/me', '/api/me', '/api/users/me'], authenticate, asyncRoute(async (req, res) => {
  const user = await userForClient(req.user);
  res.json({ user, account: user });
}));
app.post('/api/auth/change-password', authenticate, asyncRoute(async (req, res) => {
  const current = String(req.body.current_password || '');
  const nextPassword = String(req.body.new_password || '');
  if (!verifyPassword(current, req.user.password_salt, req.user.password_hash)) return res.status(403).json({ error: 'Senha atual incorreta.' });
  if (nextPassword.length < 10 || nextPassword.length > 128) return res.status(400).json({ error: 'A nova senha precisa ter entre 10 e 128 caracteres.' });
  const credentials = passwordHash(nextPassword);
  await q('UPDATE mf_users SET password_hash=$2,password_salt=$3,must_change_password=FALSE,updated_at=NOW() WHERE id=$1', [req.user.id, credentials.hash, credentials.salt]);
  res.json({ changed: true, must_change_password: false });
}));
app.post('/api/auth/logout', authenticate, (_req, res) => res.json({ ok: true }));
app.get('/api/auth/session', authenticate, asyncRoute(async (req, res) => res.json({ authenticated: true, user: await userForClient(req.user) })));

// Sessão silenciosa do MiraDM: o usuário já entrou no MiraFriends.
// O app principal envia a sessão existente no cabeçalho Authorization; o servidor
// revalida identidade, estado da conta e cargo e retorna um JWT administrativo
// temporário e restrito. Não há ticket, código de uso único, senha adicional ou tela
// de login no MiraDM. O token retornado é transportado no fragmento da URL e removido
// imediatamente pelo cliente, sem aparecer em requisições HTTP ou no Referer.
app.post('/api/auth/miradm/session', authenticate, requireMiradmStaff, miradmSessionLimiter, asyncRoute(async (req, res) => {
  const expiresIn = 8 * 60 * 60;
  const ownerOverride = isConfiguredMiradmOwner(req.user) && !isStaff(req.user);
  const token = signToken(req.user, { miradm_session: true, miradm_owner_override: ownerOverride, session_scope: 'miradm-admin' }, expiresIn);
  await writeAdminAudit(req.user.id, 'miradm_session_started', 'miradm', 'Sessão administrativa temporária iniciada silenciosamente a partir da sessão autenticada do MiraFriends.');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  res.json({ token, token_type: 'Bearer', expires_in: expiresIn, user: await userForClient(req.user) });
}));

// Account backup API — secrets and credentials are never exported.
// The client must encrypt this JSON with AES-GCM before writing a .mirafriends file.
app.get('/api/account/backup/export', authenticate, backupLimiter, asyncRoute(async (req,res)=>{
  const [profile,posts,stories,comments,reactions,following,followers,media,prefs,custom]=await Promise.all([
    q(`SELECT nickname,bio,avatar_url,banner_url,avatar_media_type,banner_media_type,miraculous,custom_miraculous_id,profile_visibility FROM mf_users WHERE id=$1`,[req.user.id]),
    q(`SELECT id,body,media_url,media_type,post_type,visibility,media_id,created_at,updated_at FROM mf_posts WHERE user_id=$1 ORDER BY id`,[req.user.id]),
    q(`SELECT id,media_url,media_type,caption,visibility,media_id,expires_at,created_at FROM mf_stories WHERE user_id=$1 AND expires_at>NOW() ORDER BY id`,[req.user.id]),
    q(`SELECT id,post_id,parent_id,body,created_at FROM mf_post_comments WHERE user_id=$1 ORDER BY id`,[req.user.id]),
    q(`SELECT post_id,reaction,created_at FROM mf_post_reactions WHERE user_id=$1 ORDER BY post_id`,[req.user.id]),
    q(`SELECT u.username,f.created_at FROM mf_follows f JOIN mf_users u ON u.id=f.followed_id WHERE f.follower_id=$1 ORDER BY f.created_at`,[req.user.id]),
    q(`SELECT u.username,f.created_at FROM mf_follows f JOIN mf_users u ON u.id=f.follower_id WHERE f.followed_id=$1 ORDER BY f.created_at`,[req.user.id]),
    q(`SELECT id,mime_type,visibility,encode(file_data,'base64') AS data_base64 FROM mf_media WHERE owner_id=$1 ORDER BY created_at DESC LIMIT 250`,[req.user.id]),
    q(`SELECT preferences FROM mf_user_preferences WHERE user_id=$1`,[req.user.id]),
    q(`SELECT id,name,symbol,color,kwami_name,is_custom FROM mf_miraculous WHERE id=$1 AND is_custom=TRUE AND created_by=$2`,[req.user.custom_miraculous_id,req.user.id])
  ]);
  const mediaBytes=media.rows.reduce((total,row)=>total+Buffer.byteLength(row.data_base64||'','base64'),0);
  if(mediaBytes>12*1024*1024)return res.status(413).json({error:'A mídia desta conta ultrapassa 12 MB nesta exportação. Exporte os arquivos de mídia separadamente ou reduza-os.'});
  const backup={
    format:'mirafriends-account-backup',version:1,backup_id:crypto.randomUUID(),exported_at:nowIso(),
    owner:{login_username:req.user.username},
    profile:profile.rows[0]||{},
    custom_miraculous:custom.rows[0]||null,
    posts:posts.rows,stories:stories.rows,comments:comments.rows,reactions:reactions.rows,
    following:following.rows,followers_snapshot:followers.rows,preferences:prefs.rows[0]?.preferences||{},restore_policy:{followers:'snapshot_only_other_users_must_confirm_their_follow_again'},
    media:media.rows
  };
  res.setHeader('Cache-Control','private, no-store');
  res.json({backup});
}));
app.post('/api/account/backup/import', authenticate, backupLimiter, asyncRoute(async(req,res)=>{
  const backup=req.body.backup;
  if(!backup||backup.format!=='mirafriends-account-backup'||backup.version!==1||!backup.owner?.login_username||!Array.isArray(backup.media)||!Array.isArray(backup.posts))return res.status(400).json({error:'Arquivo de backup MiraFriends inválido ou versão não suportada.'});
  if(String(backup.owner.login_username).toLowerCase()!==String(req.user.username).toLowerCase())return res.status(403).json({error:'Este backup pertence a outro usuário. Entre na conta original para restaurá-lo.'});
  if(!/^[0-9a-f-]{36}$/i.test(String(backup.backup_id||'')))return res.status(400).json({error:'Identificador de backup inválido.'});
  const arrays=['media','posts','stories','comments','reactions','following','followers_snapshot'];
  const caps={media:250,posts:5000,stories:300,comments:10000,reactions:10000,following:5000,followers_snapshot:5000};
  for(const key of arrays)if(!Array.isArray(backup[key]||[])||(backup[key]||[]).length>caps[key])return res.status(413).json({error:`O item ${key} excede o limite permitido para restauração.`});
  const totalBytes=(backup.media||[]).reduce((sum,item)=>sum+Buffer.byteLength(String(item.data_base64||''),'base64'),0);
  if(totalBytes>12*1024*1024)return res.status(413).json({error:'O backup contém mais de 12 MB de mídia.'});
  const client=await pool.connect();
  const mediaMap=new Map(),postMap=new Map(),commentMap=new Map();
  const counts={media:0,posts:0,stories:0,comments:0,reactions:0,following:0,followers:0,follow_requests:0};
  try{
    await client.query('BEGIN');
    // Media entries use a per-backup marker; repeated imports do not create duplicate objects.
    for(const item of backup.media||[]){
      if(!item?.id||!item.mime_type||!item.data_base64)continue;
      const backupRef=`${backup.backup_id}:media:${String(item.id).slice(0,80)}`;
      let found=await client.query('SELECT id FROM mf_media WHERE owner_id=$1 AND backup_ref=$2',[req.user.id,backupRef]);
      if(found.rowCount){mediaMap.set(String(item.id),found.rows[0].id);continue;}
      const parsed=parseDataUrl(`data:${item.mime_type};base64,${item.data_base64}`,8*1024*1024);
      const id=crypto.randomUUID();
      await client.query(`INSERT INTO mf_media(id,owner_id,mime_type,file_data,visibility,backup_ref) VALUES($1,$2,$3,$4,$5,$6)`,[id,req.user.id,parsed.mime,parsed.buffer,item.visibility==='private'?'private':'public',backupRef]);
      mediaMap.set(String(item.id),id);counts.media++;
    }
    const mediaUrl=url=>{const match=String(url||'').match(/\/api\/media\/([a-z0-9-]+)/i);return match&&mediaMap.has(match[1])?`/api/media/${mediaMap.get(match[1])}`:null;};
    // Profile is restricted to user-controlled fields. Role, verification, username and password are ignored.
    const profile=backup.profile||{};
    const avatar=mediaUrl(profile.avatar_url),banner=mediaUrl(profile.banner_url);
    await client.query(`UPDATE mf_users SET nickname=COALESCE(NULLIF($2,''),nickname),bio=$3,
      avatar_url=COALESCE($4,avatar_url),banner_url=COALESCE($5,banner_url),avatar_media_type=COALESCE(NULLIF($7,''),avatar_media_type),banner_media_type=COALESCE(NULLIF($8,''),banner_media_type),
      profile_visibility=CASE WHEN $6 IN ('public','followers','private') THEN $6 ELSE profile_visibility END,updated_at=NOW()
      WHERE id=$1`,[req.user.id,clean(profile.nickname,50),clean(profile.bio,1000),avatar,banner,profile.profile_visibility||'public',clean(profile.avatar_media_type,40),clean(profile.banner_media_type,40)]);
    // Import own posts with deterministic backup_ref keys.
    for(const item of backup.posts||[]){
      const ref=`${backup.backup_id}:post:${String(item.id)}`;
      let found=await client.query('SELECT id FROM mf_posts WHERE user_id=$1 AND backup_ref=$2',[req.user.id,ref]);
      if(found.rowCount){postMap.set(String(item.id),Number(found.rows[0].id));continue;}
      const linkedMedia=item.media_id&&mediaMap.get(String(item.media_id));
      const url=linkedMedia?`/api/media/${linkedMedia}`:null;
      const inserted=await client.query(`INSERT INTO mf_posts(user_id,body,media_url,media_type,post_type,visibility,media_id,created_at,updated_at,backup_ref)
        VALUES($1,$2,$3,$4,$5,$6,$7,COALESCE($8,NOW()),COALESCE($9,NOW()),$10) RETURNING id`,[req.user.id,clean(item.body,5000),url,clean(item.media_type,20)||'none',clean(item.post_type,20)||'post',['public','followers','private'].includes(item.visibility)?item.visibility:'public',linkedMedia||null,item.created_at,item.updated_at,ref]);
      postMap.set(String(item.id),Number(inserted.rows[0].id));counts.posts++;
    }
    // Import comments written by this account. Posts belonging to others are linked only if still present.
    for(const item of backup.comments||[]){
      let postId=postMap.get(String(item.post_id));
      if(!postId){const existingPost=await client.query('SELECT id FROM mf_posts WHERE id=$1',[item.post_id]);if(existingPost.rowCount)postId=Number(existingPost.rows[0].id);}
      if(!postId)continue;
      const ref=`${backup.backup_id}:comment:${String(item.id)}`;
      const duplicate=await client.query('SELECT id FROM mf_post_comments WHERE user_id=$1 AND backup_ref=$2',[req.user.id,ref]);
      if(duplicate.rowCount){commentMap.set(String(item.id),Number(duplicate.rows[0].id));continue;}
      const parent=commentMap.get(String(item.parent_id))||null;
      const inserted=await client.query(`INSERT INTO mf_post_comments(post_id,user_id,parent_id,body,created_at,backup_ref) VALUES($1,$2,$3,$4,COALESCE($5,NOW()),$6) RETURNING id`,[postId,req.user.id,parent,clean(item.body,2000),item.created_at,ref]);
      commentMap.set(String(item.id),Number(inserted.rows[0].id));counts.comments++;
    }
    for(const item of backup.reactions||[]){
      let postId=postMap.get(String(item.post_id));
      if(!postId){const existingPost=await client.query('SELECT id FROM mf_posts WHERE id=$1',[item.post_id]);if(existingPost.rowCount)postId=Number(existingPost.rows[0].id);}
      if(!postId)continue;
      const ref=`${backup.backup_id}:reaction:${String(item.post_id)}`;
      const saved=await client.query(`INSERT INTO mf_post_reactions(post_id,user_id,reaction,created_at,backup_ref) VALUES($1,$2,$3,COALESCE($4,NOW()),$5) ON CONFLICT DO NOTHING RETURNING id`,[postId,req.user.id,clean(item.reaction,20)||'like',item.created_at,ref]);
      counts.reactions+=saved.rowCount;
    }
    for(const item of backup.stories||[]){
      if(!item.media_id||!mediaMap.has(String(item.media_id)))continue;
      const ref=`${backup.backup_id}:story:${String(item.id)}`;
      const duplicate=await client.query('SELECT id FROM mf_stories WHERE user_id=$1 AND backup_ref=$2',[req.user.id,ref]);if(duplicate.rowCount)continue;
      const expires= item.expires_at||null;
      if(expires&&new Date(expires).getTime()<=Date.now())continue;
      const id=mediaMap.get(String(item.media_id));
      await client.query(`INSERT INTO mf_stories(user_id,media_url,media_type,caption,visibility,media_id,expires_at,created_at,backup_ref)
        VALUES($1,$2,$3,$4,$5,$6,LEAST(COALESCE($7,NOW()+INTERVAL '24 hours'),COALESCE($8,NOW())+INTERVAL '24 hours'),COALESCE($8,NOW()),$9)`,[req.user.id,`/api/media/${id}`,clean(item.media_type,20)||'image',clean(item.caption,500),['public','followers','private'].includes(item.visibility)?item.visibility:'public',id,expires,item.created_at,ref]);
      counts.stories++;
    }
    for(const item of backup.following||[]){
      const username=clean(item.username,20).toLowerCase();if(!username)continue;
      const target=await client.query('SELECT id,profile_visibility FROM mf_users WHERE username=$1 AND is_active=TRUE',[username]);
      if(!target.rowCount||Number(target.rows[0].id)===Number(req.user.id))continue;
      if(target.rows[0].profile_visibility==='private'){
        const inserted=await client.query(`INSERT INTO mf_follow_requests(requester_id,target_id,status) VALUES($1,$2,'pending') ON CONFLICT(requester_id,target_id) DO NOTHING RETURNING id`,[req.user.id,target.rows[0].id]);counts.follow_requests+=inserted.rowCount;
      }else{
        const inserted=await client.query('INSERT INTO mf_follows(follower_id,followed_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING follower_id',[req.user.id,target.rows[0].id]);counts.following+=inserted.rowCount;
      }
    }
    // Recreate inbound followers recorded in the owner's encrypted snapshot. These are
    // prior relationships; inactive/removed accounts are skipped and duplicate links are ignored.
    for(const item of backup.followers_snapshot||[]){
      const username=clean(item.username,32).toLowerCase();if(!username)continue;
      const follower=await client.query('SELECT id FROM mf_users WHERE username=$1 AND is_active=TRUE',[username]);
      if(!follower.rowCount||Number(follower.rows[0].id)===Number(req.user.id))continue;
      const inserted=await client.query('INSERT INTO mf_follows(follower_id,followed_id) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING follower_id',[follower.rows[0].id,req.user.id]);
      counts.followers+=inserted.rowCount;
    }
    const customSource=backup.custom_miraculous;
    let restoredCustomId=null;
    if(customSource&&customSource.is_custom===true){
      const stableId=`backup-${crypto.createHash('sha256').update(`${backup.backup_id}:${customSource.id}`).digest('hex').slice(0,24)}`;
      const customRow=await client.query(`INSERT INTO mf_miraculous(id,name,symbol,color,kwami_name,is_custom,created_by)
        VALUES($1,$2,$3,$4,$5,TRUE,$6) ON CONFLICT(id) DO UPDATE SET name=EXCLUDED.name,symbol=EXCLUDED.symbol,color=EXCLUDED.color,kwami_name=EXCLUDED.kwami_name RETURNING id`,
        [stableId,clean(customSource.name,60)||'Miraculous personalizado',clean(customSource.symbol,120)||'✧',/^#[0-9a-f]{6}$/i.test(clean(customSource.color,20))?clean(customSource.color,20):'#9b8cff',clean(customSource.kwami_name,60),req.user.id]);
      restoredCustomId=customRow.rows[0].id;
      await client.query('UPDATE mf_miraculous_assignments SET is_active=FALSE WHERE user_id=$1 AND is_active=TRUE',[req.user.id]);
      await client.query(`INSERT INTO mf_miraculous_assignments(miraculous_id,user_id,holder_name,is_active) VALUES($1,$2,$3,TRUE)
        ON CONFLICT(miraculous_id,user_id) DO UPDATE SET is_active=TRUE,holder_name=EXCLUDED.holder_name`,[restoredCustomId,req.user.id,req.user.nickname||req.user.username]);
      await client.query('UPDATE mf_users SET miraculous=NULL,custom_miraculous_id=$2 WHERE id=$1',[req.user.id,restoredCustomId]);
    }else{
      const base=MIRACULOUS_BY_SLUG.get(clean(backup.profile?.miraculous,80));
      if(base){
        await client.query('UPDATE mf_miraculous_assignments SET is_active=FALSE WHERE user_id=$1 AND is_active=TRUE',[req.user.id]);
        await client.query(`INSERT INTO mf_miraculous_assignments(miraculous_id,user_id,holder_name,is_active) VALUES($1,$2,$3,TRUE)
          ON CONFLICT(miraculous_id,user_id) DO UPDATE SET is_active=TRUE,holder_name=EXCLUDED.holder_name`,[base.id,req.user.id,req.user.nickname||req.user.username]);
        await client.query('UPDATE mf_users SET miraculous=$2,custom_miraculous_id=NULL WHERE id=$1',[req.user.id,base.slug]);
      }
    }
    const preferences=backup.preferences&&typeof backup.preferences==='object'?backup.preferences:{};
    await client.query(`INSERT INTO mf_user_preferences(user_id,preferences,updated_at) VALUES($1,$2::jsonb,NOW()) ON CONFLICT(user_id) DO UPDATE SET preferences=EXCLUDED.preferences,updated_at=NOW()`,[req.user.id,JSON.stringify(preferences)]);
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
  await writeAdminAudit(req.user.id,'account_backup_restored',`user:${req.user.id}`,`Backup ${backup.backup_id} restaurado sem alterar credenciais ou permissões.`).catch(()=>{});
  res.json({restored:true,counts,followers_snapshot_count:(backup.followers_snapshot||[]).length,followers_restored:true,relationship_note:'Relações antigas com contas ativas foram restauradas sem duplicação. Contas ausentes ou inativas foram ignoradas; perfis privados seguidos continuam exigindo aprovação.'});
}));


// -----------------------------------------------------------------------------
// Profiles, search, suggestions, followers and Miraculous directory
// -----------------------------------------------------------------------------
app.get('/api/profile', authenticate, asyncRoute(async (req, res) => {
  const assignments = await q(`SELECT m.id,m.name,m.symbol,m.color,a.holder_name
    FROM mf_miraculous_assignments a JOIN mf_miraculous m ON m.id=a.miraculous_id
    WHERE a.user_id=$1 AND a.is_active=TRUE ORDER BY a.created_at DESC`, [req.user.id]);
  res.json({ profile: await userForClient(req.user), miraculous: assignments.rows });
}));
app.patch('/api/me', authenticate, asyncRoute(async (req, res) => {
  const fields = [];
  const values = [req.user.id];
  const set = (column, value) => { values.push(value); fields.push(`${column}=$${values.length}`); };
  if (Object.prototype.hasOwnProperty.call(req.body, 'username') || Object.prototype.hasOwnProperty.call(req.body, 'nickname')) set('nickname', clean(req.body.username ?? req.body.nickname, 50) || req.user.nickname);
  if (Object.prototype.hasOwnProperty.call(req.body, 'bio')) set('bio', clean(req.body.bio, 1000));
  if (Object.prototype.hasOwnProperty.call(req.body, 'profile_visibility')) {
    const v = ['public', 'followers', 'private'].includes(req.body.profile_visibility) ? req.body.profile_visibility : 'public';
    set('profile_visibility', v);
  }
  if (req.body.avatar_data) {
    const media = await saveProfileMedia(req.body.avatar_data, req.user.id, 'public', 2 * 1024 * 1024);
    set('avatar_url', media.url);
    set('avatar_media_type', media.mime_type);
  }
  if (req.body.banner_data) {
    const media = await saveProfileMedia(req.body.banner_data, req.user.id, 'public', 4 * 1024 * 1024);
    set('banner_url', media.url);
    set('banner_media_type', media.mime_type);
  }
  if (!fields.length) return res.json({ user: await userForClient(req.user) });
  fields.push('updated_at=NOW()');
  const result = await q(`UPDATE mf_users SET ${fields.join(',')} WHERE id=$1 RETURNING *`, values);
  res.json({ user: await userForClient(result.rows[0]) });
}));
app.put('/api/profile', authenticate, asyncRoute(async (req, res) => {
  const body = { username: req.body.nickname, bio: req.body.bio };
  if (req.body.avatar_data) body.avatar_data = req.body.avatar_data;
  if (req.body.banner_data) body.banner_data = req.body.banner_data;
  req.body = body;
  const fields = ['updated_at=NOW()'];
  const values = [req.user.id, clean(body.username, 50), clean(body.bio, 1000)];
  fields.unshift('nickname=$2', 'bio=$3');
  if (body.avatar_data) { const media = await saveProfileMedia(body.avatar_data, req.user.id, 'public', 2 * 1024 * 1024); values.push(media.url); fields.push(`avatar_url=$${values.length}`); values.push(media.mime_type); fields.push(`avatar_media_type=$${values.length}`); }
  if (body.banner_data) { const media = await saveProfileMedia(body.banner_data, req.user.id, 'public', 4 * 1024 * 1024); values.push(media.url); fields.push(`banner_url=$${values.length}`); values.push(media.mime_type); fields.push(`banner_media_type=$${values.length}`); }
  const result = await q(`UPDATE mf_users SET ${fields.join(',')} WHERE id=$1 RETURNING *`, values);
  res.json({ user: await userForClient(result.rows[0]), profile: await userForClient(result.rows[0]) });
}));
app.get('/api/users/search', authenticate, asyncRoute(async (req, res) => {
  const term = `%${clean(req.query.q || req.query.query, 60)}%`;
  const result = await q(`SELECT u.*, EXISTS(SELECT 1 FROM mf_follows f WHERE f.follower_id=$2 AND f.followed_id=u.id) AS followed_by_me,
      EXISTS(SELECT 1 FROM mf_follow_requests fr WHERE fr.requester_id=$2 AND fr.target_id=u.id AND fr.status='pending') AS requested_by_me,
      (SELECT COUNT(*)::int FROM mf_follows f WHERE f.followed_id=u.id) AS followers_count
    FROM mf_users u WHERE u.is_active=TRUE AND u.id<>$2 AND (u.username ILIKE $1 OR u.nickname ILIKE $1)
    ORDER BY u.creator_badge DESC,u.nickname LIMIT 30`, [term, req.user.id]);
  res.json({ users: (await labelsForRecords(result.rows)).map(r => ({ ...publicUser(r), labels: r.labels || [], followed_by_me: r.followed_by_me, requested_by_me: r.requested_by_me, followers_count: r.followers_count })) });
}));
app.get('/api/users/suggestions', authenticate, asyncRoute(async (req, res) => {
  const result = await q(`SELECT u.*, EXISTS(SELECT 1 FROM mf_follows f WHERE f.follower_id=$1 AND f.followed_id=u.id) AS followed_by_me,
      EXISTS(SELECT 1 FROM mf_follow_requests fr WHERE fr.requester_id=$1 AND fr.target_id=u.id AND fr.status='pending') AS requested_by_me,
      (SELECT COUNT(*)::int FROM mf_follows f WHERE f.followed_id=u.id) AS followers_count
    FROM mf_users u WHERE u.is_active=TRUE AND u.id<>$1
    ORDER BY followed_by_me ASC,u.creator_badge DESC,u.created_at DESC LIMIT 12`, [req.user.id]);
  res.json({ users: (await labelsForRecords(result.rows)).map(r => ({ ...publicUser(r), labels: r.labels || [], followed_by_me: r.followed_by_me, requested_by_me: r.requested_by_me, followers_count: r.followers_count })) });
}));
app.get('/api/users/:id', authenticate, asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'Identificador de usuário inválido.' });
  const result = await q('SELECT * FROM mf_users WHERE id=$1 AND is_active=TRUE', [req.params.id]);
  if (!result.rowCount) return res.status(404).json({ error: 'Usuário não encontrado.' });
  const row = result.rows[0];
  const follows = await q('SELECT EXISTS(SELECT 1 FROM mf_follows WHERE follower_id=$1 AND followed_id=$2) AS following', [req.user.id, row.id]);
  const isOwner = Number(row.id) === Number(req.user.id);
  const isFollow = Boolean(follows.rows[0].following);
  if (!isOwner && !isAdmin(req.user) && row.profile_visibility === 'private') {
    return res.status(403).json({ error: 'Este perfil é privado.' });
  }
  if (!isOwner && !isAdmin(req.user) && row.profile_visibility === 'followers' && !isFollow) {
    return res.status(403).json({ error: 'Este perfil está visível apenas para seguidores.' });
  }
  const stats = await userStats(row.id);
  const posts = await getPostList(req.user.id, Number(row.id), 50, 0);
  const [profile] = await labelsForRecords([row]);
  res.json({ user: { ...publicUser(profile), labels: profile.labels || [], ...stats, followed_by_me: follows.rows[0].following }, posts });
}));
app.post('/api/users/:id/follow', authenticate, asyncRoute(async (req, res) => {
  const targetId = req.params.id;
  if (!isId(targetId) || Number(targetId) === Number(req.user.id)) return res.status(400).json({ error: 'Destino inválido.' });
  const target = await q('SELECT id,profile_visibility,nickname FROM mf_users WHERE id=$1 AND is_active=TRUE', [targetId]);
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
}));
app.get('/api/follow-requests/incoming', authenticate, asyncRoute(async (req, res) => {
  const result=await q(`SELECT r.id,r.created_at,u.id AS user_id,u.username,u.nickname,u.avatar_url,u.avatar_media_type,u.banner_media_type,u.verified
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
app.delete('/api/users/:id/follow', authenticate, asyncRoute(async (req, res) => {
  await q('DELETE FROM mf_follows WHERE follower_id=$1 AND followed_id=$2', [req.user.id, req.params.id]);
  res.json({ following: false });
}));

async function listMiraculousGroups() {
  const db = await q(`SELECT m.id,m.name,m.symbol,m.color,m.kwami_name,m.is_custom,
      u.id AS holder_id,u.nickname AS holder_name,u.avatar_url,u.avatar_media_type,u.banner_media_type,u.verified
    FROM mf_miraculous m
    LEFT JOIN mf_miraculous_assignments a ON a.miraculous_id=m.id AND a.is_active=TRUE
    LEFT JOIN mf_users u ON u.id=a.user_id AND u.is_active=TRUE
    ORDER BY m.is_custom,m.name,u.nickname`);
  const groups = [];
  const map = new Map();
  for (const row of db.rows) {
    const base = MIRACULOUS_BY_ID.get(row.id);
    const key = base?.slug || row.id;
    if (!map.has(key)) {
      const group = { key, slug: key, db_id: row.id, name: row.name, symbol: row.symbol || base?.symbol || '✧', color: row.color || base?.color || '#9b8cff', kwami_name: row.kwami_name || base?.kwami || null, is_custom: Boolean(row.is_custom), holders: [] };
      map.set(key, group); groups.push(group);
    }
    if (row.holder_id) map.get(key).holders.push({ id: Number(row.holder_id), username: row.holder_name || 'Portador', avatar_url: row.avatar_url, verified: Boolean(row.verified) });
  }
  // Garante que o seletor sempre receba os 19 grupos oficiais, inclusive os ainda vazios.
  for (const base of MIRACULOUS) {
    if (!map.has(base.slug)) groups.push({ key: base.slug, slug: base.slug, db_id: base.id, name: base.name, symbol: base.symbol, color: base.color, kwami_name: base.kwami, is_custom: false, holders: [] });
  }
  const officialCount = groups.filter(g => !g.is_custom && g.holders.length > 0).length;
  return { groups: groups.sort((a, b) => Number(a.is_custom) - Number(b.is_custom) || a.name.localeCompare(b.name, 'pt-BR')), occupied_count: officialCount };
}
app.get('/api/portadores', authenticate, asyncRoute(async (_req, res) => res.json(await listMiraculousGroups())));
app.get('/api/miraculous', authenticate, asyncRoute(async (_req, res) => {
  const { groups, occupied_count } = await listMiraculousGroups();
  res.json({ miraculous: groups.map(g => ({ ...g, holders_count: g.holders.length })), occupied_count });
}));
app.patch('/api/me/miraculous', authenticate, asyncRoute(async (req, res) => {
  const slug = clean(req.body.miraculous, 80);
  const base = MIRACULOUS_BY_SLUG.get(slug);
  if (!base) return res.status(400).json({ error: 'Miraculous inválido. Escolha uma das 19 joias oficiais.' });
  const found = await q('SELECT id FROM mf_miraculous WHERE id=$1', [base.id]);
  if (!found.rowCount) return res.status(404).json({ error: 'Miraculous ainda não cadastrado no servidor.' });
  await q('UPDATE mf_miraculous_assignments SET is_active=FALSE WHERE user_id=$1 AND is_active=TRUE', [req.user.id]);
  await q(`INSERT INTO mf_miraculous_assignments(miraculous_id,user_id,holder_name,is_active)
    VALUES($1,$2,$3,TRUE) ON CONFLICT(miraculous_id,user_id) DO UPDATE SET holder_name=EXCLUDED.holder_name,is_active=TRUE`, [base.id, req.user.id, req.user.nickname || req.user.username]);
  const updated = await q('UPDATE mf_users SET miraculous=$2,custom_miraculous_id=NULL,updated_at=NOW() WHERE id=$1 RETURNING *', [req.user.id, slug]);
  res.json({ user: await userForClient(updated.rows[0]), miraculous: slug });
}));
app.post('/api/miraculous/assign', authenticate, asyncRoute(async (req, res) => {
  const input = clean(req.body.miraculous_id || req.body.id, 80);
  const dbId = dbIdFromSlug(input);
  const exists = await q('SELECT id FROM mf_miraculous WHERE id=$1', [dbId]);
  if (!exists.rowCount) return res.status(404).json({ error: 'Miraculous não encontrado.' });
  await q(`INSERT INTO mf_miraculous_assignments(miraculous_id,user_id,holder_name,is_active)
    VALUES($1,$2,$3,TRUE) ON CONFLICT(miraculous_id,user_id) DO UPDATE SET holder_name=EXCLUDED.holder_name,is_active=TRUE`, [dbId, req.user.id, clean(req.body.holder_name || req.user.nickname, 60)]);
  res.status(201).json({ assignment: { miraculous_id: dbId, user_id: Number(req.user.id) }, message: 'Portador associado.' });
}));
app.post('/api/miraculous/custom', authenticate, asyncRoute(async (req, res) => {
  const name = clean(req.body.name, 60);
  const kwami = clean(req.body.kwami_name, 60);
  const sigil = clean(req.body.sigil || req.body.symbol, 120) || '✧';
  const color = /^#[0-9a-fA-F]{6}$/.test(clean(req.body.accent_color || req.body.color, 20)) ? clean(req.body.accent_color || req.body.color, 20) : '#9b8cff';
  if (!name) return res.status(400).json({ error: 'Informe o nome do Miraculous.' });
  const id = `custom-${crypto.randomBytes(6).toString('hex')}`;
  const result = await q(`INSERT INTO mf_miraculous(id,name,symbol,color,kwami_name,is_custom,created_by)
    VALUES($1,$2,$3,$4,$5,TRUE,$6) RETURNING *`, [id, name, sigil, color, kwami, req.user.id]);
  await q('UPDATE mf_miraculous_assignments SET is_active=FALSE WHERE user_id=$1 AND is_active=TRUE', [req.user.id]);
  await q(`INSERT INTO mf_miraculous_assignments(miraculous_id,user_id,holder_name,is_active)
    VALUES($1,$2,$3,TRUE) ON CONFLICT(miraculous_id,user_id) DO UPDATE SET is_active=TRUE`, [id, req.user.id, req.user.nickname || req.user.username]);
  const updated = await q('UPDATE mf_users SET custom_miraculous_id=$2,miraculous=NULL,updated_at=NOW() WHERE id=$1 RETURNING *', [req.user.id, id]);
  const user = await userForClient(updated.rows[0]);
  res.status(201).json({ miraculous: mapCustomMiraculous(result.rows[0]), user });
}));

// -----------------------------------------------------------------------------
// Feed, publications, reactions, comments and video endpoints
// -----------------------------------------------------------------------------
app.get(['/api/feed', '/api/posts'], authenticate, asyncRoute(async (req, res) => {
  const limit = Math.min(100, Math.max(1, asInt(req.query.limit, 40)));
  const offset = Math.max(0, asInt(req.query.offset, 0));
  res.json({ posts: await getPostList(req.user.id, null, limit, offset) });
}));
app.post('/api/posts', authenticate, asyncRoute(async (req, res) => {
  const body = clean(req.body.body || req.body.text || req.body.caption, 5000);
  const visibility = ['public', 'followers', 'private'].includes(req.body.visibility) ? req.body.visibility : 'public';
  let media = null;
  if (req.body.media_data) media = await saveMedia(req.body.media_data, req.user.id, visibility, 2 * 1024 * 1024);
  const mediaUrl = media?.url || clean(req.body.media_url || req.body.url, 2000) || null;
  if (!body && !mediaUrl) return res.status(400).json({ error: 'Adicione texto ou uma mídia.' });
  const type = ['video', 'image'].includes(req.body.media_type) ? req.body.media_type : (media ? 'image' : 'none');
  const result = await q(`INSERT INTO mf_posts(user_id,body,media_url,media_type,post_type,visibility,media_id)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [req.user.id, body, mediaUrl, type, type === 'video' ? 'video' : 'post', visibility, media?.id || null]);
  res.status(201).json({ post: result.rows[0] });
}));
app.patch('/api/posts/:id', authenticate, asyncRoute(async (req, res) => {
  const current = await q('SELECT id,user_id,media_url FROM mf_posts WHERE id=$1', [req.params.id]);
  if (!current.rowCount) return res.status(404).json({ error: 'Publicação não encontrada.' });
  if (Number(current.rows[0].user_id) !== Number(req.user.id) && !isAdmin(req.user)) return res.status(403).json({ error: 'Você não pode editar esta publicação.' });
  const body = clean(req.body.body ?? req.body.text, 5000);
  if (!body && !current.rows[0].media_url) return res.status(400).json({ error: 'A publicação precisa ter texto ou mídia.' });
  const updated = await q('UPDATE mf_posts SET body=$2,updated_at=NOW() WHERE id=$1 RETURNING *', [req.params.id, body]);
  res.json({ post: updated.rows[0] });
}));
app.post('/api/posts/:id/like', authenticate, asyncRoute(async (req, res) => {
  const post = await q('SELECT user_id FROM mf_posts WHERE id=$1', [req.params.id]);
  if (!post.rowCount) return res.status(404).json({ error: 'Publicação não encontrada.' });
  const existing = await q('SELECT 1 FROM mf_post_reactions WHERE post_id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  let liked;
  if (existing.rowCount) {
    await q('DELETE FROM mf_post_reactions WHERE post_id=$1 AND user_id=$2', [req.params.id, req.user.id]);
    liked = false;
  } else {
    await q('INSERT INTO mf_post_reactions(post_id,user_id,reaction) VALUES($1,$2,\'like\') ON CONFLICT(post_id,user_id) DO NOTHING', [req.params.id, req.user.id]);
    liked = true;
    if (Number(post.rows[0].user_id) !== Number(req.user.id)) await notifyUser(post.rows[0].user_id, 'like', { body: `${req.user.nickname || req.user.username} curtiu sua publicação.`, post_id: Number(req.params.id) }, req.user.id);
  }
  const count = await q('SELECT COUNT(*)::int AS count FROM mf_post_reactions WHERE post_id=$1', [req.params.id]);
  res.json({ liked, likes_count: count.rows[0].count });
}));
app.post('/api/posts/:id/react', authenticate, asyncRoute(async (req, res) => {
  await q('INSERT INTO mf_post_reactions(post_id,user_id,reaction) VALUES($1,$2,$3) ON CONFLICT(post_id,user_id) DO UPDATE SET reaction=EXCLUDED.reaction', [req.params.id, req.user.id, clean(req.body.reaction || 'like', 20)]);
  res.json({ reacted: true });
}));
app.delete('/api/posts/:id/react', authenticate, asyncRoute(async (req, res) => {
  await q('DELETE FROM mf_post_reactions WHERE post_id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  res.json({ reacted: false });
}));
app.get('/api/posts/:id/comments', authenticate, asyncRoute(async (req, res) => {
  const result = await q(`SELECT c.id,c.post_id,c.user_id,c.parent_id,c.body,c.created_at,u.nickname AS username,u.avatar_url
    FROM mf_post_comments c JOIN mf_users u ON u.id=c.user_id WHERE c.post_id=$1 ORDER BY c.created_at ASC LIMIT 200`, [req.params.id]);
  res.json({ comments: result.rows });
}));
app.post('/api/posts/:id/comments', authenticate, asyncRoute(async (req, res) => {
  const body = clean(req.body.body || req.body.text, 2000);
  if (!body) return res.status(400).json({ error: 'Comentário vazio.' });
  const post = await q('SELECT user_id FROM mf_posts WHERE id=$1', [req.params.id]);
  if (!post.rowCount) return res.status(404).json({ error: 'Publicação não encontrada.' });
  const parentId = req.body.parent_id && isId(req.body.parent_id) ? Number(req.body.parent_id) : null;
  if (req.body.parent_id && !parentId) return res.status(400).json({ error: 'Comentário de referência inválido.' });
  if (parentId) {
    const parent = await q('SELECT id FROM mf_post_comments WHERE id=$1 AND post_id=$2', [parentId, req.params.id]);
    if (!parent.rowCount) return res.status(400).json({ error: 'O comentário respondido não pertence a esta publicação.' });
  }
  const result = await q('INSERT INTO mf_post_comments(post_id,user_id,parent_id,body) VALUES($1,$2,$3,$4) RETURNING *', [req.params.id, req.user.id, parentId, body]);
  if (Number(post.rows[0].user_id) !== Number(req.user.id)) await notifyUser(post.rows[0].user_id, 'comment', { body: `${req.user.nickname || req.user.username} comentou em sua publicação.`, post_id: Number(req.params.id) }, req.user.id);
  res.status(201).json({ comment: { ...result.rows[0], username: req.user.nickname || req.user.username, avatar_url: req.user.avatar_url } });
}));
app.patch('/api/posts/:id/comments/:commentId', authenticate, asyncRoute(async (req, res) => {
  const current = await q('SELECT id,user_id FROM mf_post_comments WHERE id=$1 AND post_id=$2', [req.params.commentId, req.params.id]);
  if (!current.rowCount) return res.status(404).json({ error: 'Comentário não encontrado.' });
  if (Number(current.rows[0].user_id) !== Number(req.user.id) && !isAdmin(req.user)) return res.status(403).json({ error: 'Você não pode editar este comentário.' });
  const body = clean(req.body.body ?? req.body.text, 2000);
  if (!body) return res.status(400).json({ error: 'Comentário vazio.' });
  const updated = await q('UPDATE mf_post_comments SET body=$3,updated_at=NOW() WHERE id=$1 AND post_id=$2 RETURNING *', [req.params.commentId, req.params.id, body]);
  res.json({ comment: updated.rows[0] });
}));
app.delete('/api/posts/:id/comments/:commentId', authenticate, asyncRoute(async (req, res) => {
  const result = await q('DELETE FROM mf_post_comments WHERE id=$1 AND post_id=$2 AND (user_id=$3 OR $4=TRUE) RETURNING id', [req.params.commentId, req.params.id, req.user.id, isAdmin(req.user)]);
  if (!result.rowCount) return res.status(404).json({ error: 'Comentário não encontrado ou sem permissão.' });
  res.json({ deleted: true });
}));
app.delete('/api/posts/:id', authenticate, asyncRoute(async (req, res) => {
  const result = await q('DELETE FROM mf_posts WHERE id=$1 AND (user_id=$2 OR $3=TRUE) RETURNING id', [req.params.id, req.user.id, isAdmin(req.user)]);
  if (!result.rowCount) return res.status(404).json({ error: 'Publicação não encontrada ou sem permissão.' });
  res.json({ deleted: true });
}));
app.get(['/api/videos', '/api/mira-videos'], authenticate, asyncRoute(async (req, res) => {
  const result = await q(`SELECT p.*,u.nickname AS username,u.avatar_url,u.avatar_media_type,u.banner_media_type,u.verified FROM mf_posts p JOIN mf_users u ON u.id=p.user_id
    WHERE (p.media_type='video' OR p.post_type='video') AND ${visibilityClause('p', '$1')}
    ORDER BY p.created_at DESC LIMIT 100`, [req.user.id]);
  res.json({ videos: result.rows });
}));
app.post(['/api/videos', '/api/mira-videos'], authenticate, asyncRoute(async (req, res) => {
  const videoUrl = clean(req.body.video_url || req.body.media_url || req.body.url, 2000);
  const visibility = ['public','followers','private'].includes(req.body.visibility) ? req.body.visibility : 'public';
  if (!videoUrl && !req.body.media_data) return res.status(400).json({ error: 'Informe uma URL ou arquivo de vídeo.' });
  let media = null;
  if (req.body.media_data) media = await saveMedia(req.body.media_data, req.user.id, visibility, 18 * 1024 * 1024);
  const mediaUrl = media?.url || videoUrl;
  const result = await q(`INSERT INTO mf_posts(user_id,body,media_url,media_type,post_type,visibility,media_id)
    VALUES($1,$2,$3,'video','video',$4,$5) RETURNING *`, [req.user.id, clean(req.body.caption || req.body.body, 5000), mediaUrl, visibility, media?.id || null]);
  res.status(201).json({ video: result.rows[0], post: result.rows[0] });
}));

// -----------------------------------------------------------------------------
// MiraStorys — expiração fixa de 24 horas
// -----------------------------------------------------------------------------
app.get('/api/stories', authenticate, asyncRoute(async (req, res) => {
  const result = await q(`SELECT s.*,u.nickname AS username,u.avatar_url,u.avatar_media_type,u.banner_media_type,u.verified FROM mf_stories s JOIN mf_users u ON u.id=s.user_id
    WHERE s.expires_at>NOW() AND (s.user_id=$1 OR s.visibility='public' OR (s.visibility='followers' AND EXISTS(SELECT 1 FROM mf_follows f WHERE f.follower_id=$1 AND f.followed_id=s.user_id)))
    ORDER BY s.created_at DESC LIMIT 200`, [req.user.id]);
  res.json({ stories: result.rows });
}));
app.post('/api/stories', authenticate, asyncRoute(async (req, res) => {
  const visibility = ['public','followers','private'].includes(req.body.visibility) ? req.body.visibility : 'public';
  let media = null;
  if (req.body.media_data) media = await saveMedia(req.body.media_data, req.user.id, visibility, 18 * 1024 * 1024);
  const mediaUrl = media?.url || clean(req.body.media_url || req.body.url, 2000);
  if (!mediaUrl) return res.status(400).json({ error: 'Informe uma mídia para o MiraStory.' });
  const mediaType = ['image','video'].includes(req.body.media_type) ? req.body.media_type : (media?.mime_type?.startsWith('video/') ? 'video' : 'image');
  const result = await q(`INSERT INTO mf_stories(user_id,media_url,media_type,caption,visibility,media_id,expires_at)
    VALUES($1,$2,$3,$4,$5,$6,NOW()+INTERVAL '24 hours') RETURNING *`, [req.user.id, mediaUrl, mediaType, clean(req.body.caption, 500), visibility, media?.id || null]);
  if (visibility !== 'private') {
    const followers = await q('SELECT follower_id FROM mf_follows WHERE followed_id=$1 LIMIT 1000', [req.user.id]);
    const notice = visibility === 'followers' ? 'publicou um Story para seguidores.' : 'publicou um novo Story.';
    await Promise.allSettled(followers.rows.map(row => notifyUser(row.follower_id, 'story', { body:`${req.user.nickname || req.user.username} ${notice}`, story_id:Number(result.rows[0].id), url:'/' }, req.user.id)));
  }
  res.status(201).json({ story: result.rows[0] });
}));
app.delete('/api/stories/:id', authenticate, asyncRoute(async (req, res) => {
  const result = await q('DELETE FROM mf_stories WHERE id=$1 AND (user_id=$2 OR $3=TRUE) RETURNING id', [req.params.id, req.user.id, isAdmin(req.user)]);
  if (!result.rowCount) return res.status(404).json({ error: 'Story não encontrada.' });
  res.json({ deleted: true });
}));

// Public media and private message media
app.get('/api/media/:id', asyncRoute(async (req, res) => {
  const result = await q('SELECT * FROM mf_media WHERE id=$1', [req.params.id]);
  if (!result.rowCount) return res.status(404).end();
  const media = result.rows[0];
  if (media.visibility !== 'public') {
    const token = authTokenFromRequest(req);
    if (!token) return res.status(401).end();
    let payload;
    try { payload = verifyToken(token); } catch { return res.status(401).end(); }
    const viewer = await q('SELECT id,role FROM mf_users WHERE id=$1 AND is_active=TRUE', [payload.sub]);
    if (!viewer.rowCount) return res.status(401).end();
    let allowed = Number(payload.sub) === Number(media.owner_id) || isAdmin(viewer.rows[0]);
    if (!allowed && media.visibility === 'followers') {
      const access = await q(`SELECT
        EXISTS(SELECT 1 FROM mf_posts p WHERE p.media_id=$1 AND p.visibility='followers' AND EXISTS(SELECT 1 FROM mf_follows f WHERE f.follower_id=$2 AND f.followed_id=p.user_id))
        OR EXISTS(SELECT 1 FROM mf_stories s WHERE s.media_id=$1 AND s.visibility='followers' AND s.expires_at>NOW() AND EXISTS(SELECT 1 FROM mf_follows f WHERE f.follower_id=$2 AND f.followed_id=s.user_id)) AS allowed`, [media.id,payload.sub]);
      allowed = Boolean(access.rows[0]?.allowed);
    }
    if (!allowed) return res.status(403).end();
  }
  res.setHeader('Content-Type', media.mime_type);
  res.setHeader('Cache-Control', media.visibility === 'public' ? 'public, max-age=3600' : 'private, no-store');
  res.send(media.file_data);
}));

// -----------------------------------------------------------------------------
// MiraDM — legacy direct messages and shared conversation API
// -----------------------------------------------------------------------------
app.get('/api/messages/conversations', authenticate, asyncRoute(async (req, res) => {
  const result = await q(`SELECT c.id,
      CASE WHEN c.user_low_id=$1 THEN c.user_high_id ELSE c.user_low_id END AS other_user_id,
      ou.nickname AS other_username,ou.avatar_url AS other_avatar_url,ou.avatar_media_type AS other_avatar_media_type,
      lm.body AS last_message,lm.media_url AS last_media_url,lm.created_at AS last_message_at,
      (SELECT COUNT(*)::int FROM mf_messages unread WHERE unread.conversation_id=c.id AND unread.recipient_id=$1 AND unread.read_at IS NULL) AS unread_count
    FROM mf_conversation_participants cp JOIN mf_conversations c ON c.id=cp.conversation_id
    JOIN mf_users ou ON ou.id=CASE WHEN c.user_low_id=$1 THEN c.user_high_id ELSE c.user_low_id END
    LEFT JOIN LATERAL (SELECT body,media_url,created_at FROM mf_messages m WHERE m.conversation_id=c.id ORDER BY created_at DESC,id DESC LIMIT 1) lm ON TRUE
    WHERE cp.user_id=$1 ORDER BY COALESCE(lm.created_at,c.updated_at) DESC`, [req.user.id]);
  res.json({ conversations: result.rows.map(r => ({ ...r, id: Number(r.id), other_user_id: Number(r.other_user_id), last_message: r.last_message || (r.last_media_url ? 'Imagem' : '') })) });
}));
app.post('/api/messages/conversations', authenticate, asyncRoute(async (req, res) => {
  const otherId = req.body.user_id || req.body.other_user_id;
  if (!isId(otherId) || Number(otherId) === Number(req.user.id)) return res.status(400).json({ error: 'Usuário de destino inválido.' });
  const target = await q('SELECT id FROM mf_users WHERE id=$1 AND is_active=TRUE', [otherId]);
  if (!target.rowCount) return res.status(404).json({ error: 'Usuário não encontrado.' });
  const low = Math.min(Number(req.user.id), Number(otherId));
  const high = Math.max(Number(req.user.id), Number(otherId));
  const conversation = await q(`INSERT INTO mf_conversations(user_low_id,user_high_id,created_by)
    VALUES($1,$2,$3) ON CONFLICT(user_low_id,user_high_id) DO UPDATE SET updated_at=NOW() RETURNING *`, [low, high, req.user.id]);
  await q('INSERT INTO mf_conversation_participants(conversation_id,user_id) VALUES($1,$2),($1,$3) ON CONFLICT DO NOTHING', [conversation.rows[0].id, low, high]);
  await q('UPDATE mf_messages SET conversation_id=$1 WHERE conversation_id IS NULL AND LEAST(sender_id,recipient_id)=$2 AND GREATEST(sender_id,recipient_id)=$3', [conversation.rows[0].id, low, high]);
  const bundle = await getConversationBundle(conversation.rows[0].id, req.user.id);
  res.status(201).json({ conversation: { ...conversationResponse(bundle), ...conversation.rows[0] } });
}));
app.get('/api/messages/conversations/:id', authenticate, asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'Conversa inválida.' });
  const bundle = await getConversationBundle(req.params.id, req.user.id);
  if (!bundle) return res.status(404).json({ error: 'Conversa não encontrada.' });
  res.json({ conversation: conversationResponse(bundle), messages: bundle.messages });
}));
app.post('/api/messages/conversations/:id', authenticate, asyncRoute(async (req, res) => {
  const conversationId = req.params.id;
  const head = await q(`SELECT c.* FROM mf_conversations c JOIN mf_conversation_participants p ON p.conversation_id=c.id
    WHERE c.id=$1 AND p.user_id=$2`, [conversationId, req.user.id]);
  if (!head.rowCount) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const otherId = Number(head.rows[0].user_low_id) === Number(req.user.id) ? head.rows[0].user_high_id : head.rows[0].user_low_id;
  const body = clean(req.body.body || req.body.text, 5000);
  let media = null;
  if (req.body.media_data) media = await saveMedia(req.body.media_data, req.user.id, 'private', 6 * 1024 * 1024);
  if (!body && !media) return res.status(400).json({ error: 'Escreva uma mensagem ou anexe uma imagem.' });
  const message = await q(`INSERT INTO mf_messages(sender_id,recipient_id,body,media_type,conversation_id,media_id)
    VALUES($1,$2,$3,$4,$5,$6) RETURNING *`, [req.user.id, otherId, body, media ? (media.mime_type.startsWith('audio/') ? 'audio' : media.mime_type.startsWith('video/') ? 'video' : media.mime_type === 'image/gif' ? 'gif' : 'image') : 'none', conversationId, media?.id || null]);
  if (media) {
    const privateUrl = `/api/messages/${message.rows[0].id}/media`;
    await q('UPDATE mf_messages SET media_url=$2 WHERE id=$1', [message.rows[0].id, privateUrl]);
    message.rows[0].media_url = privateUrl;
    message.rows[0].has_media = 1;
  }
  await q('UPDATE mf_conversations SET updated_at=NOW() WHERE id=$1', [conversationId]);
  await q('UPDATE mf_conversation_participants SET last_read_at=NOW() WHERE conversation_id=$1 AND user_id=$2', [conversationId, req.user.id]);
  const resultMessage = { ...message.rows[0], has_media: media ? 1 : 0 };
  io.to(`user:${otherId}`).emit('message:new', resultMessage);
  await notifyUser(otherId, 'message', { body: `Nova mensagem de ${req.user.nickname || req.user.username}.`, message_id: Number(message.rows[0].id) }, req.user.id);
  await addConversationEvent(conversationId, 'conversation:message', resultMessage);
  res.status(201).json({ message: resultMessage });
}));
app.get('/api/messages/:id/media', authenticate, asyncRoute(async (req, res) => {
  const message = await q(`SELECT m.*,c.id AS conversation_ref FROM mf_messages m
    LEFT JOIN mf_conversations c ON c.id=m.conversation_id WHERE m.id=$1`, [req.params.id]);
  if (!message.rowCount || message.rows[0].deleted_at) return res.status(404).end();
  const row = message.rows[0];
  const allowed = Number(row.sender_id) === Number(req.user.id) || Number(row.recipient_id) === Number(req.user.id);
  if (!allowed) return res.status(403).end();
  if (row.media_id) {
    const media = await q('SELECT mime_type,file_data FROM mf_media WHERE id=$1', [row.media_id]);
    if (!media.rowCount) return res.status(404).end();
    res.setHeader('Content-Type', media.rows[0].mime_type);
    res.setHeader('Cache-Control', 'private, no-store');
    return res.send(media.rows[0].file_data);
  }
  return res.status(404).end();
}));
// Compatibilidade com os endpoints diretos do backend anterior.
app.get('/api/messages/:userId(\\d+)', authenticate, asyncRoute(async (req, res) => {
  const otherId = req.params.userId;
  const result = await q(`SELECT m.*,CASE WHEN m.deleted_at IS NOT NULL THEN 'Mensagem apagada' ELSE m.body END AS body,CASE WHEN m.deleted_at IS NOT NULL THEN 'none' ELSE m.media_type END AS media_type,CASE WHEN m.deleted_at IS NULL AND (m.media_id IS NOT NULL OR m.media_url IS NOT NULL) THEN 1 ELSE 0 END AS has_media
    FROM mf_messages m LEFT JOIN mf_message_hidden_for h ON h.message_id=m.id AND h.user_id=$1 WHERE h.message_id IS NULL AND ((m.sender_id=$1 AND m.recipient_id=$2) OR (m.sender_id=$2 AND m.recipient_id=$1))
    ORDER BY m.created_at ASC LIMIT 500`, [req.user.id, otherId]);
  await q('UPDATE mf_messages SET read_at=NOW() WHERE sender_id=$1 AND recipient_id=$2 AND read_at IS NULL', [otherId, req.user.id]);
  res.json({ messages: result.rows });
}));
app.post('/api/messages', authenticate, asyncRoute(async (req, res) => {
  const recipientId = req.body.recipient_id || req.body.to || req.body.user_id;
  if (!isId(recipientId) || Number(recipientId) === Number(req.user.id)) return res.status(400).json({ error: 'Destinatário inválido.' });
  const convo = await q(`INSERT INTO mf_conversations(user_low_id,user_high_id,created_by) VALUES($1,$2,$3)
    ON CONFLICT(user_low_id,user_high_id) DO UPDATE SET updated_at=NOW() RETURNING id`, [Math.min(Number(req.user.id),Number(recipientId)), Math.max(Number(req.user.id),Number(recipientId)), req.user.id]);
  const id = convo.rows[0].id;
  await q('INSERT INTO mf_conversation_participants(conversation_id,user_id) VALUES($1,$2),($1,$3) ON CONFLICT DO NOTHING', [id, Math.min(Number(req.user.id),Number(recipientId)), Math.max(Number(req.user.id),Number(recipientId))]);
  const body = clean(req.body.body || req.body.text, 5000);
  let media = null;
  if (req.body.media_data) media = await saveMedia(req.body.media_data, req.user.id, 'private', 6 * 1024 * 1024);
  if (!body && !media && !req.body.media_url) return res.status(400).json({ error: 'Mensagem vazia.' });
  const r = await q('INSERT INTO mf_messages(sender_id,recipient_id,body,media_url,media_type,conversation_id,media_id) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *', [req.user.id, recipientId, body, media ? `/api/messages/0/media` : clean(req.body.media_url,2000) || null, media ? (media.mime_type.startsWith('audio/')?'audio':media.mime_type.startsWith('video/')?'video':media.mime_type==='image/gif'?'gif':'image') : clean(req.body.media_type || 'none',20), id, media?.id || null]);
  if (media) {
    const url = `/api/messages/${r.rows[0].id}/media`;
    await q('UPDATE mf_messages SET media_url=$2 WHERE id=$1', [r.rows[0].id, url]);
    r.rows[0].media_url = url;
  }
  io.to(`user:${recipientId}`).emit('message:new', r.rows[0]);
  await notifyUser(recipientId, 'message', { body: `Nova mensagem de ${req.user.nickname || req.user.username}.` }, req.user.id);
  res.status(201).json({ message: r.rows[0] });
}));
app.patch('/api/messages/:id', authenticate, asyncRoute(async(req,res)=>{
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
  if(row.media_id){await q(`DELETE FROM mf_media m WHERE m.id=$1 AND m.owner_id=$2
    AND NOT EXISTS(SELECT 1 FROM mf_messages WHERE media_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM mf_posts WHERE media_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM mf_stories WHERE media_id=m.id)
    AND NOT EXISTS(SELECT 1 FROM mf_users WHERE avatar_url LIKE '%'||m.id||'%' OR banner_url LIKE '%'||m.id||'%')`,[row.media_id,row.sender_id]).catch(()=>{});}
  const item={id:Number(row.id),conversation_id:row.conversation_id,deleted:true,deleted_at:nowIso()};
  if(row.conversation_id)await addConversationEvent(row.conversation_id,'conversation:message:deleted',item);
  io.to(`user:${row.recipient_id}`).emit('message:deleted',item);
  io.to(`user:${row.sender_id}`).emit('message:deleted',item);
  res.json({deleted:true,scope:'everyone'});
}));
app.post('/api/messages/:id/read', authenticate, asyncRoute(async (req, res) => {
  await q('UPDATE mf_messages SET read_at=NOW() WHERE id=$1 AND recipient_id=$2', [req.params.id, req.user.id]);
  res.json({ read: true });
}));

// Kwami chat (respostas determinísticas, armazenadas no servidor)
function kwamiReply(message, kwami) {
  const text = String(message).toLowerCase();
  if (/oi|olá|ola|bom dia|boa tarde|boa noite/.test(text)) return `Olá! Eu sou ${kwami}. Como está seu dia?`;
  if (/miraculous|joia|portador/.test(text)) return 'Cada Miraculous tem sua própria história. Você já conhece os portadores da comunidade?';
  if (/jogo|games/.test(text)) return 'A área MiraGames tem desafios para jogar sozinho ou com outras pessoas.';
  if (/amigo|amizade|conversa/.test(text)) return 'Uma boa amizade começa com respeito, atenção e conversas sinceras.';
  if (/obrigad/.test(text)) return 'Por nada! Estou aqui para acompanhar suas aventuras.';
  return 'Entendi! Conte mais um pouco. Estou aqui para conversar com você.';
}
app.get('/api/kwami/chat', authenticate, asyncRoute(async (req, res) => {
  const slug = req.user.miraculous || 'borboleta';
  const kwami = clean(req.query.kwami || req.query.kwami_id || KWAMI_BY_SLUG[slug] || 'Kwami', 80);
  const result = await q('SELECT * FROM mf_kwami_chats WHERE user_id=$1 AND kwami_id=$2 ORDER BY created_at DESC LIMIT 60', [req.user.id, kwami]);
  res.json({ ai_configured: false, messages: result.rows.reverse().map(r => ({ id: Number(r.id), speaker: r.sender, body: r.message, created_at: r.created_at })) });
}));
app.post('/api/kwami/chat', authenticate, asyncRoute(async (req, res) => {
  const slug = req.user.miraculous || 'borboleta';
  const kwami = clean(req.body.kwami_id || req.body.kwami || KWAMI_BY_SLUG[slug] || 'Kwami', 80);
  const body = clean(req.body.body || req.body.message || req.body.text, 1000);
  if (!body) return res.status(400).json({ error: 'Mensagem vazia.' });
  const userMessage = await q("INSERT INTO mf_kwami_chats(user_id,kwami_id,message,sender) VALUES($1,$2,$3,'user') RETURNING *", [req.user.id, kwami, body]);
  const answer = kwamiReply(body, kwami);
  const reply = await q("INSERT INTO mf_kwami_chats(user_id,kwami_id,message,sender) VALUES($1,$2,$3,'kwami') RETURNING *", [req.user.id, kwami, answer]);
  res.status(201).json({ user_message: userMessage.rows[0], reply: reply.rows[0], message: answer, ai_mode: 'local', mode: 'local' });
}));
app.get('/api/messages/conversations/:id/kwamis', authenticate, asyncRoute(async (req, res) => {
  const member = await q('SELECT 1 FROM mf_conversation_participants WHERE conversation_id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  if (!member.rowCount) return res.status(404).json({ error: 'Conversa não encontrada.' });
  const result = await q(`SELECT k.*,u.miraculous,u.custom_miraculous_id
    FROM mf_conversation_kwami_chats k JOIN mf_users u ON u.id=k.user_id
    WHERE k.conversation_id=$1 ORDER BY k.created_at DESC LIMIT 80`, [req.params.id]);
  res.json({ ai_configured: false, messages: result.rows.reverse().map(r => ({
    id: Number(r.id), speaker: r.sender, body: r.message,
    miraculous: r.miraculous || (r.custom_miraculous_id ? `custom-${r.custom_miraculous_id}` : 'borboleta'), created_at: r.created_at
  })) });
}));
app.post('/api/messages/conversations/:id/kwamis/turn', authenticate, asyncRoute(async (req, res) => {
  const members = await q(`SELECT p.user_id,u.miraculous,u.nickname,u.custom_miraculous_id
    FROM mf_conversation_participants p JOIN mf_users u ON u.id=p.user_id
    WHERE p.conversation_id=$1 ORDER BY p.user_id`, [req.params.id]);
  if (members.rowCount !== 2 || !members.rows.some(row => Number(row.user_id) === Number(req.user.id))) {
    return res.status(404).json({ error: 'Conversa não encontrada.' });
  }
  const first = members.rows[0], second = members.rows[1];
  const slugA = first.miraculous || 'borboleta', slugB = second.miraculous || 'borboleta';
  const names = { borboleta: 'Nooroo', joaninha: 'Tikki', gato: 'Plagg', raposa: 'Trixx', tartaruga: 'Wayzz' };
  const bodyA = `${names[slugA] || 'O Kwami'}: Que bom encontrar outro Kwami! Vamos ajudar nossos portadores juntos.`;
  const bodyB = `${names[slugB] || 'O Kwami'}: Concordo! Cada um de nós pode trazer uma ideia diferente para esta conversa.`;
  const savedA = await q("INSERT INTO mf_conversation_kwami_chats(conversation_id,user_id,message,sender,miraculous) VALUES($1,$2,$3,'kwami',$4) RETURNING id,created_at", [req.params.id, first.user_id, bodyA, slugA]);
  const savedB = await q("INSERT INTO mf_conversation_kwami_chats(conversation_id,user_id,message,sender,miraculous) VALUES($1,$2,$3,'kwami',$4) RETURNING id,created_at", [req.params.id, second.user_id, bodyB, slugB]);
  const messages = [
    { id:Number(savedA.rows[0].id), speaker:'kwami', body:bodyA, miraculous:slugA, created_at:savedA.rows[0].created_at },
    { id:Number(savedB.rows[0].id), speaker:'kwami', body:bodyB, miraculous:slugB, created_at:savedB.rows[0].created_at }
  ];
  io.to(`conversation:${req.params.id}`).emit('kwami:conversation:update', { messages });
  res.json({ messages, ai_mode:'local', ai_configured:false });
}));

// -----------------------------------------------------------------------------
// Persistent notifications and opt-in Web Push
// -----------------------------------------------------------------------------
app.get('/api/notifications', authenticate, asyncRoute(async (req, res) => {
  const result = await q(`SELECT n.id,n.user_id,n.actor_id,n.notification_type AS type,n.payload,n.read_at,n.created_at,
      COALESCE(u.nickname,'MiraFriends') AS actor_username
    FROM mf_notifications n LEFT JOIN mf_users u ON u.id=n.actor_id WHERE n.user_id=$1 ORDER BY n.created_at DESC LIMIT 100`, [req.user.id]);
  const unread = result.rows.filter(n => !n.read_at).length;
  res.json({ notifications: result.rows.map(n => ({ ...n, ...(n.payload || {}) })), unread, unread_count: unread });
}));
app.patch('/api/notifications/:id/read', authenticate, asyncRoute(async (req, res) => {
  await q('UPDATE mf_notifications SET read_at=NOW() WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  res.json({ read: true });
}));
app.post('/api/notifications/:id/read', authenticate, asyncRoute(async (req, res) => {
  await q('UPDATE mf_notifications SET read_at=NOW() WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  res.json({ read: true });
}));
app.patch('/api/notifications/read-all', authenticate, asyncRoute(async (req, res) => {
  await q('UPDATE mf_notifications SET read_at=NOW() WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
  res.json({ read: true });
}));
app.post('/api/notifications/read-all', authenticate, asyncRoute(async (req, res) => {
  await q('UPDATE mf_notifications SET read_at=NOW() WHERE user_id=$1 AND read_at IS NULL', [req.user.id]);
  res.json({ read: true });
}));
app.get('/api/push/public-key', (_req, res) => res.json({ configured: vapidReady, public_key: vapidReady ? process.env.VAPID_PUBLIC_KEY : null }));
app.post('/api/push/subscribe', authenticate, pushLimiter, asyncRoute(async (req, res) => {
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
app.post('/api/push/test', authenticate, pushLimiter, asyncRoute(async (req,res)=>{
  if(!vapidReady)return res.status(503).json({error:'VAPID não está configurado no servidor.'});
  const subs=await q('SELECT id,subscription FROM mf_push_subscriptions WHERE user_id=$1',[req.user.id]);
  const results=await Promise.allSettled(subs.rows.map(async row=>{
    try{await webpush.sendNotification(row.subscription,JSON.stringify({title:'MiraFriends',body:'Notificação de teste recebida!',type:'test',url:'/'}),{TTL:120});}
    catch(error){if([404,410].includes(Number(error.statusCode)))await q('DELETE FROM mf_push_subscriptions WHERE id=$1',[row.id]);throw error;}
  }));
  const sent=results.filter(r=>r.status==='fulfilled').length;
  res.json({sent_count:sent,failed_count:results.length-sent,subscription_count:subs.rowCount,configured:vapidReady});
}));
// Direct 1:1 WebRTC calls for MiraDM. The server only handles authenticated signaling;
// audio/video media flows peer-to-peer and may need an externally configured TURN service.
app.post('/api/direct-calls', authenticate, asyncRoute(async (req,res)=>{
  const peerId=Number(req.body.recipient_id);
  const callType=req.body.call_type==='video'?'video':'voice';
  if(!Number.isSafeInteger(peerId)||peerId<1||peerId===Number(req.user.id))return res.status(400).json({error:'Destinatário inválido.'});
  const peer=await q('SELECT id,username,nickname,is_active FROM mf_users WHERE id=$1',[peerId]);
  if(!peer.rowCount||!peer.rows[0].is_active)return res.status(404).json({error:'Usuário indisponível.'});
  const existing=await q(`SELECT id FROM mf_direct_calls WHERE status IN ('ringing','accepted') AND created_at>NOW()-INTERVAL '2 minutes' AND (caller_id=$1 OR recipient_id=$1 OR caller_id=$2 OR recipient_id=$2) LIMIT 1`,[req.user.id,peerId]);
  if(existing.rowCount)return res.status(409).json({error:'Um dos usuários já está em outra chamada.'});
  const id=crypto.randomUUID();
  const result=await q(`INSERT INTO mf_direct_calls(id,caller_id,recipient_id,call_type,status,created_at,updated_at)
    VALUES($1,$2,$3,$4,'ringing',NOW(),NOW()) RETURNING id,caller_id,recipient_id,call_type,status,created_at`,[id,req.user.id,peerId,callType]);
  const call={...result.rows[0],caller_name:req.user.nickname||req.user.username,recipient_name:peer.rows[0].nickname||peer.rows[0].username};
  io.to(`user:${peerId}`).emit('direct-call:incoming',call);
  await notifyUser(peerId,'direct_call',{body:`${call.caller_name} está ligando para você.`,call_id:id,call_type:callType},req.user.id).catch(()=>{});
  res.status(201).json({call});
}));
app.get('/api/direct-calls/incoming', authenticate, asyncRoute(async(req,res)=>{
  const result=await q(`SELECT c.id,c.caller_id,c.recipient_id,c.call_type,c.status,c.created_at,u.username AS caller_username,u.nickname AS caller_nickname,u.avatar_url AS caller_avatar
    FROM mf_direct_calls c JOIN mf_users u ON u.id=c.caller_id
    WHERE c.recipient_id=$1 AND c.status='ringing' AND c.created_at>NOW()-INTERVAL '90 seconds'
    ORDER BY c.created_at DESC LIMIT 5`,[req.user.id]);
  res.json({calls:result.rows});
}));
app.get('/api/direct-calls/:id', authenticate, asyncRoute(async(req,res)=>{
  const result=await q(`SELECT c.*,a.username AS caller_username,a.nickname AS caller_nickname,b.username AS recipient_username,b.nickname AS recipient_nickname
    FROM mf_direct_calls c JOIN mf_users a ON a.id=c.caller_id JOIN mf_users b ON b.id=c.recipient_id
    WHERE c.id=$1 AND (c.caller_id=$2 OR c.recipient_id=$2)`,[req.params.id,req.user.id]);
  if(!result.rowCount)return res.status(404).json({error:'Chamada não encontrada.'});
  res.json({call:result.rows[0]});
}));
app.patch('/api/direct-calls/:id/respond', authenticate, asyncRoute(async(req,res)=>{
  const decision=['accepted','declined'].includes(req.body.status)?req.body.status:null;
  if(!decision)return res.status(400).json({error:'Resposta de chamada inválida.'});
  const client=await pool.connect();let row;
  try{
    await client.query('BEGIN');
    const found=await client.query('SELECT * FROM mf_direct_calls WHERE id=$1 FOR UPDATE',[req.params.id]);
    if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Chamada não encontrada.'});}
    row=found.rows[0];
    if(Number(row.recipient_id)!==Number(req.user.id)){await client.query('ROLLBACK');return res.status(403).json({error:'Somente o destinatário pode responder.'});}
    if(row.status!=='ringing'){await client.query('ROLLBACK');return res.status(409).json({error:'Esta chamada já foi respondida ou encerrada.'});}
    const result=await client.query(`UPDATE mf_direct_calls SET status=$2,accepted_at=CASE WHEN $2='accepted' THEN NOW() ELSE NULL END,ended_at=CASE WHEN $2='declined' THEN NOW() ELSE NULL END,updated_at=NOW() WHERE id=$1 RETURNING *`,[req.params.id,decision]);row=result.rows[0];
    await client.query(`INSERT INTO mf_admin_audit(actor_id,action,target,details) VALUES($1,$2,$3,$4)`,[req.user.id,`direct_call_${decision}`,`direct_call:${req.params.id}`,`Chamada ${decision}.`]);
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
  const event={call_id:row.id,status:row.status,call_type:row.call_type,by_user_id:Number(req.user.id)};
  io.to(`user:${row.caller_id}`).emit('direct-call:status',event);
  await notifyUser(row.caller_id,decision==='accepted'?'direct_call_accepted':'direct_call_declined',{body:decision==='accepted'?'Sua chamada foi atendida.':'Sua chamada foi recusada.',call_id:row.id},req.user.id).catch(()=>{});
  res.json({call:row});
}));
app.patch('/api/direct-calls/:id/end', authenticate, asyncRoute(async(req,res)=>{
  const result=await q(`UPDATE mf_direct_calls SET status='ended',ended_at=NOW(),updated_at=NOW()
    WHERE id=$1 AND (caller_id=$2 OR recipient_id=$2) AND status IN ('ringing','accepted') RETURNING *`,[req.params.id,req.user.id]);
  if(!result.rowCount)return res.status(404).json({error:'Chamada ativa não encontrada.'});
  const row=result.rows[0],other=Number(row.caller_id)===Number(req.user.id)?Number(row.recipient_id):Number(row.caller_id);
  io.to(`user:${other}`).emit('direct-call:status',{call_id:row.id,status:'ended',by_user_id:Number(req.user.id)});
  await notifyUser(other,'direct_call_ended',{body:'A chamada foi encerrada.',call_id:row.id},req.user.id).catch(()=>{});
  res.json({ended:true,call_id:row.id});
}));
app.post('/api/direct-calls/:id/signals', authenticate, asyncRoute(async(req,res)=>{
  const signal=req.body.signal;
  if(!signal||typeof signal!=='object'||Buffer.byteLength(JSON.stringify(signal))>128*1024)return res.status(413).json({error:'Sinal de chamada inválido ou muito grande.'});
  const targetId=Number(req.body.target_user_id);
  const call=await q(`SELECT id,caller_id,recipient_id,status FROM mf_direct_calls WHERE id=$1 AND status IN ('ringing','accepted') AND (caller_id=$2 OR recipient_id=$2)`,[req.params.id,req.user.id]);
  if(!call.rowCount)return res.status(404).json({error:'Chamada indisponível.'});
  const row=call.rows[0],expected=Number(row.caller_id)===Number(req.user.id)?Number(row.recipient_id):Number(row.caller_id);
  if(targetId!==expected)return res.status(403).json({error:'Destinatário do sinal não participa desta chamada.'});
  const inserted=await q(`INSERT INTO mf_direct_call_signals(call_id,sender_id,target_id,signal) VALUES($1,$2,$3,$4::jsonb) RETURNING id,created_at`,[row.id,req.user.id,targetId,JSON.stringify(signal)]);
  const item={id:Number(inserted.rows[0].id),call_id:row.id,sender_id:Number(req.user.id),signal,created_at:inserted.rows[0].created_at};
  io.to(`user:${targetId}`).emit('direct-call:signal',item);
  res.status(201).json({signal_id:item.id});
}));
app.get('/api/direct-calls/:id/signals', authenticate, asyncRoute(async(req,res)=>{
  const member=await q(`SELECT 1 FROM mf_direct_calls WHERE id=$1 AND (caller_id=$2 OR recipient_id=$2)`,[req.params.id,req.user.id]);
  if(!member.rowCount)return res.status(404).json({error:'Chamada não encontrada.'});
  const after=Math.max(0,asInt(req.query.after,0));
  const result=await q(`SELECT id,sender_id,signal,created_at FROM mf_direct_call_signals WHERE call_id=$1 AND target_id=$2 AND id>$3 ORDER BY id LIMIT 200`,[req.params.id,req.user.id,after]);
  res.json({signals:result.rows.map(x=>({...x,id:Number(x.id),sender_id:Number(x.sender_id)}))});
}));

app.get('/api/realtime/config', (_req, res) => {
  let extra = [];
  try { extra = JSON.parse(process.env.TURN_SERVERS_JSON || '[]'); if (!Array.isArray(extra)) extra = []; } catch { extra = []; }
  res.json({ ice_servers: [{ urls: 'stun:stun.l.google.com:19302' }, ...extra] });
});
app.get('/api/users/:id/presence', authenticate, asyncRoute(async(req,res)=>{
  if(!isId(req.params.id))return res.status(400).json({error:'Usuário inválido.'});
  const result=await q('SELECT id,last_seen_at FROM mf_users WHERE id=$1 AND is_active=TRUE',[req.params.id]);
  if(!result.rowCount)return res.status(404).json({error:'Usuário não encontrado.'});
  const last=result.rows[0].last_seen_at;
  res.json({user_id:Number(result.rows[0].id),online:Boolean(last&&Date.now()-new Date(last).getTime()<120000),last_seen_at:last||null});
}));
app.post('/api/presence/heartbeat', authenticate, asyncRoute(async (req, res) => {
  await q('UPDATE mf_users SET last_seen_at=NOW() WHERE id=$1', [req.user.id]);
  io.emit('presence:update', { user_id: Number(req.user.id), last_seen_at: nowIso() });
  res.json({ ok: true });
}));

// -----------------------------------------------------------------------------
// Multi-holder Miraculous calls — signalling only; WebRTC carries media device-to-device
// -----------------------------------------------------------------------------
async function callDetails(callId, viewerId) {
  const call = await q('SELECT * FROM mf_miraculous_calls WHERE id=$1', [callId]);
  if (!call.rowCount) return null;
  const member = await q('SELECT status FROM mf_miraculous_call_participants WHERE call_id=$1 AND user_id=$2', [callId, viewerId]);
  const allowed = Number(call.rows[0].caller_id) === Number(viewerId) || member.rowCount;
  if (!allowed) return { forbidden: true };
  const participants = await q(`SELECT p.user_id,p.status,u.nickname AS username,u.avatar_url FROM mf_miraculous_call_participants p
    JOIN mf_users u ON u.id=p.user_id WHERE p.call_id=$1 ORDER BY p.responded_at NULLS FIRST,p.user_id`, [callId]);
  const mine = participants.rows.find(p => Number(p.user_id) === Number(viewerId));
  return { ...call.rows[0], caller_id: Number(call.rows[0].caller_id), participants: participants.rows.map(p => ({ ...p, user_id: Number(p.user_id) })), participant_status: mine?.status || 'caller' };
}
app.post('/api/miraculous/calls', authenticate, asyncRoute(async (req, res) => {
  let keys = Array.isArray(req.body.miraculous_keys) ? req.body.miraculous_keys.map(x => clean(x,80)) : [];
  if (req.body.all === true) keys = MIRACULOUS.map(x => x.slug);
  const dbKeys = keys.map(dbIdFromSlug);
  if (!dbKeys.length) return res.status(400).json({ error: 'Selecione pelo menos um Miraculous.' });
  const holders = await q(`SELECT DISTINCT u.id FROM mf_miraculous_assignments a JOIN mf_users u ON u.id=a.user_id
    WHERE a.is_active=TRUE AND a.miraculous_id=ANY($1::varchar[]) AND u.is_active=TRUE AND u.id<>$2`, [dbKeys, req.user.id]);
  if (!holders.rowCount) return res.status(404).json({ error: 'Nenhum outro portador está disponível para esta chamada.' });
  const callType=req.body.call_type==='video'?'video':'voice';
  const id = crypto.randomUUID();
  await q('INSERT INTO mf_miraculous_calls(id,caller_id,miraculous_keys,call_type) VALUES($1,$2,$3::jsonb,$4)', [id, req.user.id, JSON.stringify(keys),callType]);
  for (const holder of holders.rows) {
    await q('INSERT INTO mf_miraculous_call_participants(call_id,user_id) VALUES($1,$2)', [id, holder.id]);
    await notifyUser(holder.id, 'miraculous_call', { body: `${req.user.nickname || req.user.username} está chamando o seu Miraculous.`, call_id: id }, req.user.id);
  }
  const call = await callDetails(id, req.user.id);
  res.status(201).json({ call });
}));
app.get('/api/miraculous/calls/incoming', authenticate, asyncRoute(async (req, res) => {
  const found = await q(`SELECT c.id FROM mf_miraculous_calls c JOIN mf_miraculous_call_participants p ON p.call_id=c.id
    WHERE p.user_id=$1 AND p.status IN ('invited','accepted') AND c.status IN ('ringing','active') ORDER BY c.created_at DESC LIMIT 10`, [req.user.id]);
  const calls = [];
  for (const row of found.rows) calls.push(await callDetails(row.id, req.user.id));
  res.json({ calls });
}));
app.get('/api/miraculous/calls/:id', authenticate, asyncRoute(async (req, res) => {
  const call = await callDetails(req.params.id, req.user.id);
  if (!call) return res.status(404).json({ error: 'Chamada não encontrada.' });
  if (call.forbidden) return res.status(403).json({ error: 'Acesso negado.' });
  res.json({ call });
}));
app.patch('/api/miraculous/calls/:id/respond', authenticate, asyncRoute(async (req, res) => {
  const status = req.body.status === 'accepted' ? 'accepted' : 'declined';
  const client = await pool.connect();
  let callerId = null;
  try {
    await client.query('BEGIN');
    const callState = await client.query("SELECT id,status,caller_id FROM mf_miraculous_calls WHERE id=$1 AND status IN ('ringing','active') FOR UPDATE", [req.params.id]);
    if (!callState.rowCount) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error:'Esta chamada já foi encerrada ou expirou.' });
    }
    callerId = Number(callState.rows[0].caller_id);
    const updated = await client.query("UPDATE mf_miraculous_call_participants SET status=$3,responded_at=NOW() WHERE call_id=$1 AND user_id=$2 AND status='invited' RETURNING user_id", [req.params.id, req.user.id, status]);
    if (!updated.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error:'Convite de chamada não encontrado ou já respondido.' });
    }
    if (status === 'accepted') {
      await client.query("UPDATE mf_miraculous_calls SET status='active' WHERE id=$1 AND status='ringing'", [req.params.id]);
    } else {
      const remaining = await client.query("SELECT COUNT(*)::int AS n FROM mf_miraculous_call_participants WHERE call_id=$1 AND status='invited'", [req.params.id]);
      const accepted = await client.query("SELECT COUNT(*)::int AS n FROM mf_miraculous_call_participants WHERE call_id=$1 AND status='accepted'", [req.params.id]);
      if (Number(remaining.rows[0].n) === 0 && Number(accepted.rows[0].n) === 0) {
        await client.query("UPDATE mf_miraculous_calls SET status='declined',ended_at=NOW() WHERE id=$1 AND status='ringing'", [req.params.id]);
      }
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
  if (status === 'accepted') await notifyUser(callerId, 'miraculous_call_accepted', { body:`${req.user.nickname || req.user.username} aceitou sua chamada.`, call_id:req.params.id }, req.user.id);
  const call = await callDetails(req.params.id, req.user.id);
  io.to(`call:${req.params.id}`).emit('miraculous-call:update', call);
  res.json({ call });
}));
app.patch('/api/miraculous/calls/:id', authenticate, asyncRoute(async (req, res) => {
  const allowed = await q(`SELECT 1 FROM mf_miraculous_calls c LEFT JOIN mf_miraculous_call_participants p ON p.call_id=c.id
    WHERE c.id=$1 AND (c.caller_id=$2 OR p.user_id=$2)`, [req.params.id, req.user.id]);
  if (!allowed.rowCount) return res.status(404).json({ error: 'Chamada não encontrada.' });
  await q("UPDATE mf_miraculous_calls SET status='ended',ended_at=NOW() WHERE id=$1 AND status IN ('ringing','active')", [req.params.id]);
  const call = await callDetails(req.params.id, req.user.id);
  io.to(`call:${req.params.id}`).emit('miraculous-call:ended', call);
  res.json({ call });
}));
app.post('/api/miraculous/calls/:id/signals', authenticate, asyncRoute(async (req, res) => {
  const targetId = req.body.target_user_id;
  if (!isId(targetId) || Number(targetId) === Number(req.user.id) || !req.body.signal || typeof req.body.signal !== 'object') return res.status(400).json({ error: 'Sinal WebRTC inválido.' });
  if (Buffer.byteLength(JSON.stringify(req.body.signal))>128*1024) return res.status(413).json({error:'Sinal WebRTC maior que o limite permitido.'});
  const member = await q(`SELECT 1 FROM mf_miraculous_calls c WHERE c.id=$1 AND c.status IN ('ringing','active')
    AND (c.caller_id=$3 OR EXISTS(SELECT 1 FROM mf_miraculous_call_participants p WHERE p.call_id=c.id AND p.user_id=$3))
    AND (c.caller_id=$2 OR EXISTS(SELECT 1 FROM mf_miraculous_call_participants p WHERE p.call_id=c.id AND p.user_id=$2))`, [req.params.id, targetId, req.user.id]);
  if (!member.rowCount) return res.status(403).json({ error: 'Participantes inválidos para sinalização.' });
  const saved = await q('INSERT INTO mf_miraculous_call_signals(call_id,sender_id,target_user_id,signal) VALUES($1,$2,$3,$4::jsonb) RETURNING id', [req.params.id, req.user.id, targetId, JSON.stringify(req.body.signal)]);
  io.to(`user:${targetId}`).emit('miraculous-call:signal', { call_id: req.params.id, id: Number(saved.rows[0].id), sender_id: Number(req.user.id), signal: req.body.signal });
  res.status(201).json({ sent: true, id: Number(saved.rows[0].id) });
}));
app.get('/api/miraculous/calls/:id/signals', authenticate, asyncRoute(async (req, res) => {
  const participant = await q(`SELECT 1 FROM mf_miraculous_calls c LEFT JOIN mf_miraculous_call_participants p ON p.call_id=c.id
    WHERE c.id=$1 AND (c.caller_id=$2 OR p.user_id=$2)`, [req.params.id, req.user.id]);
  if (!participant.rowCount) return res.status(404).json({ error:'Chamada não encontrada.' });
  const result = await q(`SELECT id,sender_id,signal,created_at FROM mf_miraculous_call_signals
    WHERE call_id=$1 AND target_user_id=$2 AND id>$3 ORDER BY id LIMIT 100`, [req.params.id, req.user.id, Math.max(0,asInt(req.query.after,0))]);
  res.json({ signals: result.rows.map(r => ({ ...r, id: Number(r.id), sender_id: Number(r.sender_id) })) });
}));

// -----------------------------------------------------------------------------
// MiraEventos
// -----------------------------------------------------------------------------
app.get('/api/events', authenticate, asyncRoute(async (_req, res) => {
  const result = await q(`SELECT e.*,u.nickname AS creator_name,COUNT(a.user_id)::int AS attendees
    FROM mf_events e JOIN mf_users u ON u.id=e.creator_id LEFT JOIN mf_event_attendees a ON a.event_id=e.id
    WHERE e.visibility='public' GROUP BY e.id,u.id ORDER BY e.starts_at NULLS LAST,e.created_at DESC LIMIT 100`);
  res.json({ events: result.rows });
}));
app.post('/api/events', authenticate, asyncRoute(async (req, res) => {
  const title = clean(req.body.title, 120);
  if (!title) return res.status(400).json({ error: 'Informe o título do evento.' });
  const visibility = ['public','private'].includes(req.body.visibility) ? req.body.visibility : 'public';
  const result = await q(`INSERT INTO mf_events(creator_id,title,description,starts_at,ends_at,cover_url,visibility)
    VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [req.user.id, title, clean(req.body.description, 2000), req.body.starts_at || null, req.body.ends_at || null, clean(req.body.cover_url, 2000) || null, visibility]);
  if (visibility === 'public') {
    const followers = await q('SELECT follower_id FROM mf_follows WHERE followed_id=$1 LIMIT 1000', [req.user.id]);
    await Promise.allSettled(followers.rows.map(row => notifyUser(row.follower_id, 'event', { body:`${req.user.nickname || req.user.username} criou o evento ${title}.`, event_id:Number(result.rows[0].id), url:'/' }, req.user.id)));
  }
  res.status(201).json({ event: result.rows[0] });
}));
app.post('/api/events/:id/attend', authenticate, asyncRoute(async (req, res) => {
  const exists = await q('SELECT id FROM mf_events WHERE id=$1', [req.params.id]);
  if (!exists.rowCount) return res.status(404).json({ error: 'Evento não encontrado.' });
  await q('INSERT INTO mf_event_attendees(event_id,user_id,status) VALUES($1,$2,$3) ON CONFLICT(event_id,user_id) DO UPDATE SET status=EXCLUDED.status', [req.params.id, req.user.id, req.body.status === 'interested' ? 'interested' : 'going']);
  const event = await q('SELECT creator_id FROM mf_events WHERE id=$1', [req.params.id]);
  if (Number(event.rows[0].creator_id) !== Number(req.user.id)) await notifyUser(event.rows[0].creator_id, 'event_attend', { body: `${req.user.nickname || req.user.username} confirmou presença no seu evento.`, event_id: Number(req.params.id) }, req.user.id);
  res.json({ attending: true });
}));

// -----------------------------------------------------------------------------
// MiraGames online rooms, invites, events, chat, scoreboard and Socket.IO
// -----------------------------------------------------------------------------
app.get('/api/games/catalog', (_req, res) => res.json({ games: GAME_CATALOG }));
app.get('/api/games/rooms', authenticate, asyncRoute(async (req, res) => {
  const game = clean(req.query.game_id, 80);
  const params = game ? [game] : [];
  const result = await q(`SELECT r.*,u.nickname AS host_name,(SELECT COUNT(*)::int FROM mf_game_room_players p WHERE p.room_id=r.id) AS player_count
    FROM mf_game_rooms r JOIN mf_users u ON u.id=r.host_user_id
    WHERE r.status IN ('lobby','playing') AND r.visibility='public' ${game ? 'AND r.game_id=$1' : ''}
    ORDER BY r.created_at DESC LIMIT 50`, params);
  res.json({ rooms: result.rows.map(r => ({ id:Number(r.id), room_code:r.room_code, game_id:r.game_id, game_title:GAME_BY_SLUG.get(r.game_id)?.title || r.game_id, host_name:r.host_name, player_count:r.player_count, max_players:r.max_players, status:r.status, visibility:r.visibility })) });
}));
app.post('/api/games/rooms', authenticate, asyncRoute(async (req, res) => {
  const gameId = clean(req.body.game_id, 80);
  if (!GAME_BY_SLUG.has(gameId)) return res.status(400).json({ error: 'Jogo não reconhecido pelo catálogo do MiraGames.' });
  const maxPlayers = Math.min(8, Math.max(2, asInt(req.body.max_players, 4)));
  const visibility = req.body.visibility === 'private' ? 'private' : 'public';
  let code = null;
  for (let i=0;i<12;i++) {
    const candidate = makeRoomCode();
    const collision = await q('SELECT 1 FROM mf_game_rooms WHERE room_code=$1', [candidate]);
    if (!collision.rowCount) { code = candidate; break; }
  }
  if (!code) return res.status(503).json({ error: 'Não foi possível gerar um código livre para a sala. Tente novamente.' });
  const result = await q(`INSERT INTO mf_game_rooms(room_code,game_id,host_user_id,max_players,visibility,status,state)
    VALUES($1,$2,$3,$4,$5,'lobby','{}'::jsonb) RETURNING id`, [code, gameId, req.user.id, maxPlayers, visibility]);
  await q('INSERT INTO mf_game_room_players(room_id,user_id,ready) VALUES($1,$2,TRUE)', [result.rows[0].id, req.user.id]);
  await recordGameEvent(result.rows[0].id, req.user.id, 'room_created', { code, game_id: gameId });
  const bundle = await getRoomBundle(code, req.user.id);
  io.to('games:lobby').emit('game:room:created', bundle.room);
  res.status(201).json(bundle);
}));
app.post('/api/games/rooms/:code/join', authenticate, asyncRoute(async (req, res) => {
  const found = await q('SELECT * FROM mf_game_rooms WHERE room_code=$1', [String(req.params.code).toUpperCase()]);
  if (!found.rowCount) return res.status(404).json({ error: 'Sala não encontrada.' });
  const room = found.rows[0];
  if (room.status !== 'lobby') return res.status(409).json({ error: 'Esta partida já começou; novas entradas estão fechadas.' });
  const existing = await q('SELECT 1 FROM mf_game_room_players WHERE room_id=$1 AND user_id=$2', [room.id, req.user.id]);
  if (room.visibility === 'private' && !existing.rowCount) return res.status(403).json({ error: 'Esta sala é privada; aceite um convite para entrar.' });
  const count = await q('SELECT COUNT(*)::int AS n FROM mf_game_room_players WHERE room_id=$1', [room.id]);
  if (!existing.rowCount && count.rows[0].n >= room.max_players) return res.status(409).json({ error: 'A sala está cheia.' });
  await q('INSERT INTO mf_game_room_players(room_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [room.id, req.user.id]);
  await recordGameEvent(room.id, req.user.id, 'player_joined', { username: req.user.nickname });
  await emitRoomUpdate(room.room_code);
  res.json(await getRoomBundle(room.room_code, req.user.id));
}));
app.get('/api/games/rooms/:code', authenticate, asyncRoute(async (req, res) => {
  const bundle = await getRoomBundle(req.params.code, req.user.id);
  if (!bundle) return res.status(404).json({ error: 'Sala não encontrada.' });
  if (bundle.forbidden) return res.status(403).json({ error: 'Sala privada.' });
  res.json(bundle);
}));
app.get('/api/games/rooms/:code/events', authenticate, asyncRoute(async (req, res) => {
  const bundle = await getRoomBundle(req.params.code, req.user.id);
  if (!bundle) return res.status(404).json({ error: 'Sala não encontrada.' });
  if (bundle.forbidden || !bundle.self.joined) return res.status(403).json({ error: 'Entre na sala para consultar os eventos.' });
  const roomId = bundle.room.id;
  const result = await q(`SELECT e.id,e.actor_id,e.event_type,e.payload,e.created_at,u.nickname AS username
    FROM mf_game_room_events e LEFT JOIN mf_users u ON u.id=e.actor_id WHERE e.room_id=$1 AND e.id>$2 ORDER BY e.id LIMIT 200`, [roomId, Math.max(0,asInt(req.query.after,0))]);
  res.json({ events: result.rows.map(e => ({ ...e, id:Number(e.id), actor_id:e.actor_id ? Number(e.actor_id) : null })) });
}));
app.post('/api/games/rooms/:code/ready', authenticate, asyncRoute(async (req, res) => {
  const room = await q('SELECT id FROM mf_game_rooms WHERE room_code=$1', [String(req.params.code).toUpperCase()]);
  if (!room.rowCount) return res.status(404).json({ error: 'Sala não encontrada.' });
  const ready = req.body.ready !== false;
  const changed = await q('UPDATE mf_game_room_players SET ready=$3 WHERE room_id=$1 AND user_id=$2 RETURNING *', [room.rows[0].id, req.user.id, ready]);
  if (!changed.rowCount) return res.status(403).json({ error: 'Você não está nesta sala.' });
  await recordGameEvent(room.rows[0].id, req.user.id, 'player_ready', { ready });
  await emitRoomUpdate(String(req.params.code).toUpperCase());
  res.json({ player: changed.rows[0], room: await getRoomBundle(req.params.code, req.user.id) });
}));
app.post('/api/games/rooms/:code/start', authenticate, asyncRoute(async (req, res) => {
  const code=String(req.params.code).toUpperCase();
  const room=await q("SELECT * FROM mf_game_rooms WHERE room_code=$1 AND host_user_id=$2 AND status='lobby'",[code,req.user.id]);
  if (!room.rowCount) return res.status(403).json({ error: 'Somente o anfitrião pode iniciar uma sala em espera.' });
  const players=await q('SELECT user_id,ready FROM mf_game_room_players WHERE room_id=$1 ORDER BY joined_at',[room.rows[0].id]);
  if (players.rowCount<2) return res.status(409).json({ error:'A partida precisa de pelo menos dois jogadores.' });
  if (players.rows.some(p=>!p.ready)) return res.status(409).json({ error:'Todos os jogadores precisam marcar que estão prontos.' });
  const namesResult=await q('SELECT id,nickname FROM mf_users WHERE id=ANY($1::bigint[])',[players.rows.map(p=>p.user_id)]);
  const names=Object.fromEntries(namesResult.rows.map(r=>[String(r.id),r.nickname]));
  const state=initialGameState(room.rows[0].game_id,players.rows.map(p=>p.user_id));
  await q("UPDATE mf_game_rooms SET status='playing',state=$2::jsonb,version=version+1,updated_at=NOW() WHERE id=$1",[room.rows[0].id,JSON.stringify(state)]);
  await recordGameEvent(room.rows[0].id, req.user.id, 'game_started', { game_id:room.rows[0].game_id, player_count:players.rowCount });
  await emitRoomUpdate(code);
  res.json(await getRoomBundle(code, req.user.id));
}));
app.post('/api/games/rooms/:code/actions', authenticate, asyncRoute(async (req, res) => {
  const code=String(req.params.code).toUpperCase();
  const roomResult=await q('SELECT * FROM mf_game_rooms WHERE room_code=$1',[code]);
  if(!roomResult.rowCount)return res.status(404).json({error:'Sala não encontrada.'});
  const rawRoom=roomResult.rows[0];
  const member=await q('SELECT 1 FROM mf_game_room_players WHERE room_id=$1 AND user_id=$2',[rawRoom.id,req.user.id]);
  if(!member.rowCount)return res.status(403).json({error:'Entre na sala antes de enviar ações.'});
  if(rawRoom.status!=='playing')return res.status(409).json({error:'A partida não está em andamento.'});
  const action=req.body.action;
  if(!action||typeof action!=='object'||Array.isArray(action))return res.status(400).json({error:'Ação de jogo inválida.'});
  const players=await q('SELECT p.user_id,u.nickname FROM mf_game_room_players p JOIN mf_users u ON u.id=p.user_id WHERE p.room_id=$1 ORDER BY p.joined_at',[rawRoom.id]);
  const ids=players.rows.map(p=>Number(p.user_id)), names=Object.fromEntries(players.rows.map(p=>[String(p.user_id),p.nickname]));
  const state=safeJson(rawRoom.state,{});
  const result=applyGameAction(rawRoom.game_id,state,action,req.user.id,ids,names);
  if(result.error)return res.status(409).json({error:result.error});
  await q('UPDATE mf_game_rooms SET state=$2::jsonb,status=$3,version=version+1,updated_at=NOW() WHERE id=$1',[rawRoom.id,JSON.stringify(result.state),result.finished?'finished':'playing']);
  if(result.score)await q('UPDATE mf_game_room_players SET score=score+$3 WHERE room_id=$1 AND user_id=$2',[rawRoom.id,req.user.id,result.score]);
  await recordGameEvent(rawRoom.id,req.user.id,'action',{action,finished:Boolean(result.finished)});
  await emitRoomUpdate(code);
  res.json({room:await getRoomBundle(code,req.user.id)});
}));
app.post('/api/games/rooms/:code/leave', authenticate, asyncRoute(async (req, res) => {
  const room = await q('SELECT id,host_user_id FROM mf_game_rooms WHERE room_code=$1', [String(req.params.code).toUpperCase()]);
  if (!room.rowCount) return res.status(404).json({ error: 'Sala não encontrada.' });
  await q('DELETE FROM mf_game_room_players WHERE room_id=$1 AND user_id=$2', [room.rows[0].id, req.user.id]);
  if (Number(room.rows[0].host_user_id) === Number(req.user.id)) {
    const next = await q('SELECT user_id FROM mf_game_room_players WHERE room_id=$1 ORDER BY joined_at LIMIT 1', [room.rows[0].id]);
    if (next.rowCount) await q('UPDATE mf_game_rooms SET host_user_id=$2,updated_at=NOW(),version=version+1 WHERE id=$1', [room.rows[0].id, next.rows[0].user_id]);
    else await q("UPDATE mf_game_rooms SET status='closed',updated_at=NOW(),version=version+1 WHERE id=$1", [room.rows[0].id]);
  }
  await recordGameEvent(room.rows[0].id, req.user.id, 'player_left', {});
  await emitRoomUpdate(String(req.params.code).toUpperCase());
  res.json({ left: true });
}));
app.post('/api/games/rooms/:code/invites', authenticate, asyncRoute(async (req, res) => {
  const room = await q('SELECT id,room_code,game_id FROM mf_game_rooms WHERE room_code=$1 AND host_user_id=$2', [String(req.params.code).toUpperCase(), req.user.id]);
  if (!room.rowCount) return res.status(403).json({ error: 'Somente o anfitrião pode convidar pessoas.' });
  const ids = [...new Set((Array.isArray(req.body.user_ids) ? req.body.user_ids : []).filter(isId).map(Number))].filter(id => id !== Number(req.user.id)).slice(0, 20);
  const invited = [];
  for (const userId of ids) {
    const exists = await q('SELECT id FROM mf_users WHERE id=$1 AND is_active=TRUE', [userId]);
    if (!exists.rowCount) continue;
    const result = await q(`INSERT INTO mf_game_room_invites(room_id,inviter_id,invitee_id) VALUES($1,$2,$3)
      ON CONFLICT(room_id,invitee_id) DO UPDATE SET status='pending',created_at=NOW() RETURNING id`, [room.rows[0].id, req.user.id, userId]);
    invited.push({ id:Number(result.rows[0].id), user_id:userId });
    await notifyUser(userId, 'game_invite', { body: `${req.user.nickname} convidou você para uma sala do MiraGames.`, room_code:room.rows[0].room_code }, req.user.id);
  }
  res.status(201).json({ invited });
}));
app.get('/api/games/invites', authenticate, asyncRoute(async (req, res) => {
  const result = await q(`SELECT i.id,i.status,r.room_code,r.game_id,u.nickname AS inviter
    FROM mf_game_room_invites i JOIN mf_game_rooms r ON r.id=i.room_id JOIN mf_users u ON u.id=i.inviter_id
    WHERE i.invitee_id=$1 AND i.status='pending' ORDER BY i.created_at DESC LIMIT 50`, [req.user.id]);
  res.json({ invites: result.rows.map(r => ({ ...r, id:Number(r.id), game_title:GAME_BY_SLUG.get(r.game_id)?.title || r.game_id })) });
}));
app.post('/api/games/invites/:id/respond', authenticate, asyncRoute(async (req, res) => {
  const accept = req.body.accept === true || req.body.accept === 'true';
  const result = await q(`UPDATE mf_game_room_invites SET status=$3 WHERE id=$1 AND invitee_id=$2 AND status='pending'
    RETURNING room_id`, [req.params.id, req.user.id, accept ? 'accepted' : 'declined']);
  if (!result.rowCount) return res.status(404).json({ error: 'Convite não encontrado.' });
  if (!accept) return res.json({ accepted:false });
  const room = await q('SELECT * FROM mf_game_rooms WHERE id=$1', [result.rows[0].room_id]);
  if (!room.rowCount || room.rows[0].status !== 'lobby') return res.status(409).json({ error: 'A sala já foi encerrada ou a partida começou.' });
  const count = await q('SELECT COUNT(*)::int AS n FROM mf_game_room_players WHERE room_id=$1', [room.rows[0].id]);
  if (count.rows[0].n >= room.rows[0].max_players) return res.status(409).json({ error: 'A sala está cheia.' });
  await q('INSERT INTO mf_game_room_players(room_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [room.rows[0].id, req.user.id]);
  await emitRoomUpdate(room.rows[0].room_code);
  res.json({ accepted:true, room:await getRoomBundle(room.rows[0].room_code,req.user.id) });
}));
app.post('/api/games/rooms/:code/chat', authenticate, asyncRoute(async (req, res) => {
  const code = String(req.params.code).toUpperCase();
  const bundle = await getRoomBundle(code, req.user.id);
  if (!bundle || bundle.forbidden || !bundle.self.joined) return res.status(403).json({ error: 'Entre na sala para conversar.' });
  const text = clean(req.body.text || req.body.body, 600);
  if (!text) return res.status(400).json({ error: 'Mensagem vazia.' });
  const event = await recordGameEvent(bundle.room.id, req.user.id, 'chat', { text });
  const message = { id:Number(event.id), user_id:Number(req.user.id), username:req.user.nickname, text, created_at:event.created_at };
  io.to(`game:${code}`).emit('game:chat', message);
  res.status(201).json({ message });
}));
app.get('/api/games/leaderboard', authenticate, asyncRoute(async (req, res) => {
  const game = clean(req.query.game, 80);
  const result = await q(`SELECT s.user_id,u.nickname AS username,MAX(s.score)::int AS score FROM mf_game_scores s
    JOIN mf_users u ON u.id=s.user_id WHERE s.game_id=$1 GROUP BY s.user_id,u.nickname ORDER BY score DESC LIMIT 25`, [game]);
  res.json({ leaderboard:result.rows });
}));
app.post('/api/games/scores', authenticate, asyncRoute(async (req, res) => {
  const game = clean(req.body.game_id, 80);
  const score = Math.max(0, Math.min(1000000, asInt(req.body.score, 0)));
  if (!game) return res.status(400).json({ error: 'Informe o jogo.' });
  const result = await q('INSERT INTO mf_game_scores(user_id,game_id,score) VALUES($1,$2,$3) RETURNING *', [req.user.id, game, score]);
  res.status(201).json({ score:result.rows[0] });
}));

// -----------------------------------------------------------------------------
// Reports and moderation
// -----------------------------------------------------------------------------
app.post('/api/reports', authenticate, reportLimiter, asyncRoute(async (req, res) => {
  const type = ['user','post'].includes(req.body.target_type) ? req.body.target_type : 'post';
  if (!isId(req.body.target_id)) return res.status(400).json({ error: 'Alvo da denúncia inválido.' });
  const reason = clean(req.body.reason, 100);
  if (!reason) return res.status(400).json({ error: 'Selecione um motivo.' });
  const client=await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',[String(req.user.id),`${type}:${req.body.target_id}`]);
    if(type==='user'){
      if(Number(req.body.target_id)===Number(req.user.id)) { await client.query('ROLLBACK'); return res.status(400).json({error:'Você não pode denunciar a própria conta.'}); }
      const target=await client.query('SELECT id FROM mf_users WHERE id=$1 AND is_active=TRUE',[req.body.target_id]);
      if(!target.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Conta denunciada não encontrada.'});}
    }else{
      const target=await client.query('SELECT id,user_id FROM mf_posts WHERE id=$1',[req.body.target_id]);
      if(!target.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Publicação denunciada não encontrada.'});}
      if(Number(target.rows[0].user_id)===Number(req.user.id)){await client.query('ROLLBACK');return res.status(400).json({error:'Você não pode denunciar sua própria publicação.'});}
    }
    const exists=await client.query('SELECT id FROM mf_reports WHERE reporter_id=$1 AND target_type=$2 AND target_id=$3 LIMIT 1',[req.user.id,type,req.body.target_id]);
    if(exists.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'Você já enviou uma denúncia para este conteúdo/conta.'});}
    const result=await client.query(`INSERT INTO mf_reports(reporter_id,target_type,target_id,reason,submitted_content)
      VALUES($1,$2,$3,$4,$5) RETURNING id,created_at`,[req.user.id,type,req.body.target_id,reason,clean(req.body.submitted_content,2000)]);
    await client.query('COMMIT');
    res.status(201).json({report:result.rows[0],submitted:true});
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
}));
app.get('/api/admin/stats', authenticate, requireAdmin, asyncRoute(async (_req, res) => {
  const result = await q(`SELECT (SELECT COUNT(*)::int FROM mf_users) AS users,
    (SELECT COUNT(*)::int FROM mf_posts) AS posts,
    (SELECT COUNT(*)::int FROM mf_stories WHERE expires_at>NOW()) AS active_stories,
    (SELECT COUNT(*)::int FROM mf_game_rooms WHERE status IN ('lobby','playing')) AS active_games`);
  res.json({ stats:result.rows[0], version:API_VERSION });
}));
app.get('/api/admin/users/search', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  const term = `%${clean(req.query.q, 60)}%`;
  const result = await q(`SELECT * FROM mf_users WHERE username ILIKE $1 OR nickname ILIKE $1 ORDER BY nickname LIMIT 50`, [term]);
  res.json({ users:await publicUsers(result.rows) });
}));
app.get('/api/admin/profile-labels', authenticate, requireStaff, (_req, res) => {
  res.json({ labels: PROFILE_LABELS });
});
app.patch('/api/admin/users/:id/labels', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: 'Identificador de usuário inválido.' });
  const target = await q('SELECT id,role,creator_badge FROM mf_users WHERE id=$1', [req.params.id]);
  if (!target.rowCount) return res.status(404).json({ error: 'Conta não encontrada.' });
  if (!Array.isArray(req.body.labels) || req.body.labels.length > PROFILE_LABELS.length) {
    return res.status(400).json({ error: 'Envie uma lista válida de etiquetas.' });
  }
  const keys = [...new Set(req.body.labels.map(value => clean(value, 40)))];
  if (keys.some(key => !PROFILE_LABEL_BY_KEY.has(key))) return res.status(400).json({ error: 'Uma ou mais etiquetas não são reconhecidas.' });
  const targetUser = target.rows[0];
  if (keys.includes('app_admin') && !['owner','creator','admin'].includes(targetUser.role)) {
    return res.status(400).json({ error: 'A etiqueta ADM do app exige que a conta tenha cargo administrativo.' });
  }
  if (keys.includes('app_creator') && !(['owner','creator'].includes(targetUser.role) || targetUser.creator_badge === true)) {
    return res.status(400).json({ error: 'A etiqueta Criador do app só pode ser atribuída a uma conta reconhecida como criadora.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM mf_user_labels WHERE user_id=$1', [targetUser.id]);
    for (const key of keys) {
      await client.query(`INSERT INTO mf_user_labels(user_id,label_key,assigned_by)
        VALUES($1,$2,$3) ON CONFLICT(user_id,label_key) DO NOTHING`, [targetUser.id, key, req.user.id]);
    }
    await client.query(`INSERT INTO mf_admin_audit(actor_id,action,target,details)
      VALUES($1,'profile_labels_updated',$2,$3)`, [req.user.id, `user:${targetUser.id}`, `Etiquetas: ${keys.length ? keys.join(', ') : 'nenhuma'}`]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
  const updated = await q('SELECT * FROM mf_users WHERE id=$1', [targetUser.id]);
  await notifyUser(targetUser.id,'profile_label_updated',{body:'A equipe atualizou as etiquetas oficiais do seu perfil.'},req.user.id).catch(()=>{});
  res.json({ user: await userForClient(updated.rows[0]) });
}));
app.patch('/api/admin/users/:id/verified', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  const verified = req.body.verified === true || req.body.verified === 1 || req.body.verified === 'true';
  const result = await q('UPDATE mf_users SET verified=$2,updated_at=NOW() WHERE id=$1 RETURNING *', [req.params.id, verified]);
  if (!result.rowCount) return res.status(404).json({ error: 'Conta não encontrada.' });
  res.json({ user:publicUser(result.rows[0]) });
}));

// -----------------------------------------------------------------------------
// Administrative panel used by MiraDM — each route checks the caller's role.
// -----------------------------------------------------------------------------
async function writeAdminAudit(actorId, action, target, details = '') {
  await q('INSERT INTO mf_admin_audit(actor_id,action,target,details) VALUES($1,$2,$3,$4)',
    [actorId || null, clean(action,80), clean(target,160), clean(details,2000)]);
}
app.get('/api/admin/overview', authenticate, requireStaff, asyncRoute(async (_req, res) => {
  const result = await q(`SELECT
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
}));
app.get('/api/admin/reports', authenticate, requireStaff, asyncRoute(async (_req, res) => {
  const result = await q(`SELECT r.*,u.nickname AS reporter_username,CASE WHEN r.target_type='user' THEN (SELECT nickname FROM mf_users WHERE id=r.target_id) ELSE (SELECT us.nickname FROM mf_posts p JOIN mf_users us ON us.id=p.user_id WHERE p.id=r.target_id) END AS target_username
    FROM mf_reports r LEFT JOIN mf_users u ON u.id=r.reporter_id
    ORDER BY CASE r.status WHEN 'open' THEN 0 WHEN 'reviewing' THEN 1 ELSE 2 END,r.created_at DESC LIMIT 250`);
  res.json({ reports:result.rows });
}));
app.get('/api/admin/users', authenticate, requireStaff, asyncRoute(async (req, res) => {
  const term = `%${clean(req.query.q,60)}%`;
  const result = await q(`SELECT id,username,nickname,role,creator_badge,is_active,verified,created_at,suspended_until,suspension_source,suspension_reason
    FROM mf_users WHERE username ILIKE $1 OR nickname ILIKE $1
    ORDER BY created_at DESC LIMIT 200`, [term]);
  const enriched = await labelsForRecords(result.rows);
  res.json({ users:enriched.map(u => ({ id:Number(u.id), username:u.nickname || u.username,
    login_username:u.username, role:u.role === 'creator' ? 'owner' : u.role, creator_badge:Boolean(u.creator_badge), verified:Boolean(u.verified),
    labels:u.labels || [], suspended:!u.is_active, banned:!u.is_active && !u.suspended_until && ['manual_ban','manual'].includes(u.suspension_source), suspension_reason:u.suspension_reason || '', created_at:u.created_at })) });
}));
app.get('/api/admin/official-accounts', authenticate, requireStaff, asyncRoute(async(_req,res)=>{
  const result=await q(`SELECT oa.id,oa.user_id,oa.display_name,oa.is_active,oa.created_at,oa.updated_at,
    u.username,u.nickname,u.bio,u.avatar_url,u.banner_url,u.verified,u.miraculous
    FROM mf_official_accounts oa JOIN mf_users u ON u.id=oa.user_id ORDER BY oa.created_at DESC`);
  res.json({accounts:result.rows.map(row=>({...row,id:Number(row.id),user_id:Number(row.user_id)}))});
}));
app.post('/api/admin/official-accounts', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
  const adminPassword=String(req.body.admin_password||'');
  if(!verifyPassword(adminPassword,req.user.password_salt,req.user.password_hash))return res.status(403).json({error:'Confirme a senha da sua conta MiraFriends para criar uma conta oficial.'});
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
  if(req.body.avatar_data){const media=await saveProfileMedia(req.body.avatar_data,userId,'public',2*1024*1024);set('avatar_url',media.url);set('avatar_media_type',media.mime_type);}
  if(req.body.banner_data){const media=await saveProfileMedia(req.body.banner_data,userId,'public',4*1024*1024);set('banner_url',media.url);set('banner_media_type',media.mime_type);}
  if(fields.length){fields.push('updated_at=NOW()');await q(`UPDATE mf_users SET ${fields.join(',')} WHERE id=$1`,values);}
  if(Object.hasOwn(req.body,'display_name'))await q('UPDATE mf_official_accounts SET display_name=$2,updated_at=NOW() WHERE id=$1',[req.params.id,clean(req.body.display_name,80)]);
  const updated=await q(`SELECT oa.*,u.username,u.nickname,u.bio,u.avatar_url,u.banner_url FROM mf_official_accounts oa JOIN mf_users u ON u.id=oa.user_id WHERE oa.id=$1`,[req.params.id]);
  await writeAdminAudit(req.user.id,'official_account_updated',`official:${req.params.id}`,'Perfil oficial atualizado.');
  res.json({account:updated.rows[0]});
}));
app.patch('/api/admin/official-accounts/:id/active', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
  if (!isId(req.params.id)) return res.status(400).json({error:'Identificador inválido.'});
  const active=req.body.active===true;
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const found=await client.query(`SELECT oa.id,oa.user_id,u.is_active,u.suspension_source FROM mf_official_accounts oa JOIN mf_users u ON u.id=oa.user_id WHERE oa.id=$1 FOR UPDATE OF oa,u`,[req.params.id]);
    if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Conta oficial não encontrada.'});}
    const row=found.rows[0];
    await client.query('UPDATE mf_official_accounts SET is_active=$2,disabled_at=CASE WHEN $2 THEN NULL ELSE NOW() END,updated_at=NOW() WHERE id=$1',[req.params.id,active]);
    if(active) {
      // Só remove a suspensão criada pelo próprio desligamento da conta oficial.
      await client.query("UPDATE mf_users SET is_active=TRUE,suspension_reason='',suspension_source=NULL,suspended_until=NULL,updated_at=NOW() WHERE id=$1 AND suspension_source='official_account_disabled'",[row.user_id]);
    } else if(row.is_active || row.suspension_source==='official_account_disabled') {
      // Não substitui uma suspensão/banimento manual ou originado de denúncias.
      await client.query("UPDATE mf_users SET is_active=FALSE,suspension_reason='Conta oficial desativada pela equipe.',suspension_source='official_account_disabled',updated_at=NOW() WHERE id=$1 AND (is_active=TRUE OR suspension_source='official_account_disabled')",[row.user_id]);
    }
    await client.query(`INSERT INTO mf_admin_audit(actor_id,action,target,details) VALUES($1,$2,$3,$4)`,[req.user.id,active?'official_account_reactivated':'official_account_deactivated',`official:${req.params.id}`,`Estado ativo=${active}`]);
    await client.query('COMMIT');
    res.json({active,user_id:Number(row.user_id)});
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
}));
app.delete('/api/admin/official-accounts/:id', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
  const found=await q('SELECT user_id FROM mf_official_accounts WHERE id=$1 AND is_active=TRUE',[req.params.id]);
  if(!found.rowCount)return res.status(404).json({error:'Conta oficial não encontrada.'});
  await q('UPDATE mf_official_accounts SET is_active=FALSE,disabled_at=NOW(),updated_at=NOW() WHERE id=$1',[req.params.id]);
  await q("UPDATE mf_users SET is_active=FALSE,suspension_reason=$2,suspension_source='official_account_disabled',updated_at=NOW() WHERE id=$1 AND (is_active=TRUE OR suspension_source='official_account_disabled')",[found.rows[0].user_id,'Conta oficial desativada pela equipe.']);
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
app.get('/api/admin/audit', authenticate, requireStaff, asyncRoute(async (_req, res) => {
  const result = await q('SELECT id,actor_id,action,target,details,created_at FROM mf_admin_audit ORDER BY created_at DESC,id DESC LIMIT 150');
  res.json({ logs:result.rows.map(x => ({ ...x, id:Number(x.id), actor_id:x.actor_id == null ? null : Number(x.actor_id) })) });
}));
app.get('/api/admin/miraculous/holders', authenticate, requireStaff, asyncRoute(async (_req, res) => {
  const result = await q(`SELECT a.user_id,u.nickname,u.username,u.role,u.is_active,u.created_at,
      m.id AS miraculous_id,m.name AS miraculous_name,m.is_custom,m.admin_id,
      m.name AS custom_name,m.symbol AS custom_sigil,m.color AS custom_color,m.kwami_name AS custom_kwami_name
    FROM mf_miraculous_assignments a JOIN mf_miraculous m ON m.id=a.miraculous_id
    JOIN mf_users u ON u.id=a.user_id WHERE a.is_active=TRUE AND u.is_active=TRUE
    ORDER BY m.is_custom,m.name,u.nickname`);
  res.json({ holders:result.rows.map(h => ({ id:Number(h.user_id), username:h.nickname || h.username,
    role:h.role === 'creator' ? 'owner' : h.role, suspended:!h.is_active, created_at:h.created_at,
    miraculous:h.is_custom ? null : slugFromDb(h.miraculous_id),
    custom_miraculous_id:h.is_custom ? Number(h.admin_id) : null,
    custom_name:h.is_custom ? h.custom_name : null, custom_sigil:h.is_custom ? h.custom_sigil : null,
    custom_color:h.is_custom ? h.custom_color : null, custom_kwami_name:h.is_custom ? h.custom_kwami_name : null })) });
}));
app.get('/api/admin/games/rooms', authenticate, requireStaff, asyncRoute(async (_req, res) => {
  const result = await q(`SELECT r.id,r.room_code,r.game_id,r.max_players,r.visibility,r.status,
      u.nickname AS host_username,
      (SELECT COUNT(*)::int FROM mf_game_room_players p WHERE p.room_id=r.id) AS players
    FROM mf_game_rooms r JOIN mf_users u ON u.id=r.host_user_id
    ORDER BY r.created_at DESC LIMIT 150`);
  res.json({ rooms:result.rows.map(r => ({ ...r, id:Number(r.id), players:Number(r.players), max_players:Number(r.max_players),
    game_title:GAME_BY_SLUG.get(r.game_id)?.title || r.game_id })) });
}));
app.get('/api/admin/miraculous/calls', authenticate, requireStaff, asyncRoute(async (_req, res) => {
  const result = await q(`SELECT c.id,c.status,c.miraculous_keys AS selected_keys,c.created_at,
      u.nickname AS caller_username,
      (SELECT COUNT(*)::int FROM mf_miraculous_call_participants p WHERE p.call_id=c.id) AS recipients,
      (SELECT COUNT(*)::int FROM mf_miraculous_call_participants p WHERE p.call_id=c.id AND p.status='accepted') AS accepted
    FROM mf_miraculous_calls c JOIN mf_users u ON u.id=c.caller_id ORDER BY c.created_at DESC LIMIT 150`);
  res.json({ calls:result.rows.map(c => ({ ...c, recipients:Number(c.recipients), accepted:Number(c.accepted), selected_keys:c.selected_keys || [] })) });
}));
app.patch('/api/admin/users/:id/suspend', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  if (!isId(req.params.id) || Number(req.params.id) === Number(req.user.id)) return res.status(400).json({ error:'Não é permitido alterar esta conta.' });
  const suspended = req.body.suspended === true || req.body.suspended === 1 || req.body.suspended === 'true';
  const target = await q('SELECT id,role FROM mf_users WHERE id=$1', [req.params.id]);
  if (!target.rowCount) return res.status(404).json({ error:'Conta não encontrada.' });
  if (['owner','creator'].includes(target.rows[0].role) && req.user.role !== 'creator') return res.status(403).json({ error:'Esta conta não pode ser suspensa por este cargo.' });
  const reason=clean(req.body.reason,1000) || (suspended?'Suspensão administrativa.':'');
  await q(`UPDATE mf_users SET is_active=$2,suspended_until=NULL,suspension_reason=$3,suspension_source=$4,updated_at=NOW() WHERE id=$1`, [req.params.id, !suspended, reason, suspended?'manual':null]);
  if(suspended)await q(`INSERT INTO mf_moderation_actions(user_id,action_type,reason,actor_id) VALUES($1,'manual_suspend',$2,$3)`,[req.params.id,reason,req.user.id]);
  await writeAdminAudit(req.user.id, suspended ? 'user_suspended' : 'user_reactivated', `user:${req.params.id}`, `Conta ${suspended ? 'suspensa' : 'reativada'}. ${reason}`);
  if(suspended)await notifyUser(req.params.id,'account_suspended',{body:reason,reason});
  else await notifyUser(req.params.id,'account_reactivated',{body:'Sua conta foi reativada pela equipe.'});
  res.json({ suspended, reason });
}));
app.patch('/api/admin/users/:id/ban', authenticate, requireAdmin, asyncRoute(async(req,res)=>{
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
app.patch('/api/admin/users/:id/role', authenticate, requireOwner, asyncRoute(async (req, res) => {
  const role = clean(req.body.role,24);
  if (!['user','analyst','moderator','admin'].includes(role)) return res.status(400).json({ error:'Cargo inválido.' });
  if (!isId(req.params.id) || Number(req.params.id) === Number(req.user.id)) return res.status(400).json({ error:'Conta de destino inválida.' });
  const result = await q('UPDATE mf_users SET role=$2,updated_at=NOW() WHERE id=$1 AND role NOT IN (\'owner\',\'creator\') RETURNING id,role', [req.params.id, role]);
  if (!result.rowCount) return res.status(404).json({ error:'Conta não encontrada ou protegida.' });
  await writeAdminAudit(req.user.id, 'user_role_changed', `user:${req.params.id}`, `Novo cargo: ${role}`);
  res.json({ user:{ id:Number(result.rows[0].id), role:result.rows[0].role } });
}));
app.patch('/api/admin/reports/:id', authenticate, requireModerator, asyncRoute(async (req, res) => {
  const status=['reviewing','resolved','dismissed'].includes(req.body.status)?req.body.status:null;
  if(!status)return res.status(400).json({error:'Status da denúncia inválido.'});
  if(status==='dismissed'&&req.body.is_valid===true)return res.status(400).json({error:'Uma denúncia descartada não pode ser marcada como válida.'});
  const note=clean(req.body.review_note,2000);
  const client=await pool.connect();
  let notification=null, sanction=null, reportRow=null;
  try{
    await client.query('BEGIN');
    const current=await client.query('SELECT * FROM mf_reports WHERE id=$1 FOR UPDATE',[req.params.id]);
    if(!current.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'Denúncia não encontrada.'});}
    const valid=status==='dismissed'?false:(typeof req.body.is_valid==='boolean'?req.body.is_valid:Boolean(current.rows[0].is_valid));
    const updated=await client.query(`UPDATE mf_reports SET status=$2,review_note=$3,reviewed_by=$4,reviewed_at=NOW(),is_valid=$5 WHERE id=$1 RETURNING *`,[req.params.id,status,note,req.user.id,valid]);
    reportRow=updated.rows[0];
    let targetUserId=reportRow.target_type==='user'?Number(reportRow.target_id):null;
    if(reportRow.target_type==='post'){
      const owner=await client.query('SELECT user_id FROM mf_posts WHERE id=$1',[reportRow.target_id]);
      if(owner.rowCount)targetUserId=Number(owner.rows[0].user_id);
    }
    if(targetUserId){
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))',['moderation',String(targetUserId)]);
      const count=await client.query(`SELECT COUNT(DISTINCT r.reporter_id)::int AS total
        FROM mf_reports r LEFT JOIN mf_posts p ON r.target_type='post' AND p.id=r.target_id
        WHERE r.is_valid=TRUE AND r.reporter_id<>$1
          AND ((r.target_type='user' AND r.target_id=$1) OR (r.target_type='post' AND p.user_id=$1))`,[targetUserId]);
      const validCount=Number(count.rows[0].total);
      const target=await client.query('SELECT id,role,is_active,suspended_until,suspension_source,suspension_reason FROM mf_users WHERE id=$1 FOR UPDATE',[targetUserId]);
      if(target.rowCount&&!['owner','creator'].includes(target.rows[0].role)){
        const u=target.rows[0];
        if(validCount>3&&u.is_active&&u.suspension_source!=='manual_ban'&&u.suspension_source!=='manual'){
          const reason='Suspensão temporária automática após quatro ou mais denúncias válidas de pessoas diferentes. A equipe pode revisar esta decisão.';
          const until=new Date(Date.now()+24*60*60*1000);
          await client.query(`UPDATE mf_users SET is_active=FALSE,suspended_until=$2,suspension_reason=$3,suspension_source='valid_reports',updated_at=NOW() WHERE id=$1`,[targetUserId,until,reason]);
          await client.query(`INSERT INTO mf_moderation_actions(user_id,action_type,reason,report_id,actor_id,expires_at) VALUES($1,'temporary_suspend',$2,$3,$4,$5)`,[targetUserId,reason,reportRow.id,req.user.id,until]);
          await client.query(`INSERT INTO mf_admin_audit(actor_id,action,target,details) VALUES($1,'automatic_temporary_suspension',$2,$3)`,[req.user.id,`user:${targetUserId}`,`Conta recebeu ${validCount} denúncias válidas distintas; suspensão de 24 horas.`]);
          sanction={user_id:targetUserId,type:'temporary',until:until.toISOString(),valid_reports:validCount};
          notification={userId:targetUserId,type:'account_suspended',payload:{body:reason,reason,until:until.toISOString()}};
        }else if(validCount<=3&&!u.is_active&&u.suspension_source==='valid_reports'){
          const reason='Suspensão automática revertida após revisão das denúncias válidas.';
          await client.query(`UPDATE mf_users SET is_active=TRUE,suspended_until=NULL,suspension_reason='',suspension_source=NULL,updated_at=NOW() WHERE id=$1`,[targetUserId]);
          await client.query(`INSERT INTO mf_moderation_actions(user_id,action_type,reason,report_id,actor_id) VALUES($1,'automatic_suspension_reversed',$2,$3,$4)`,[targetUserId,reason,reportRow.id,req.user.id]);
          await client.query(`INSERT INTO mf_admin_audit(actor_id,action,target,details) VALUES($1,'automatic_suspension_reversed',$2,$3)`,[req.user.id,`user:${targetUserId}`,`Contagem atual de denúncias válidas: ${validCount}.`]);
          sanction={user_id:targetUserId,type:'reversed',valid_reports:validCount};
          notification={userId:targetUserId,type:'account_reactivated',payload:{body:reason,reason}};
        }
      }
    }
    await client.query(`INSERT INTO mf_admin_audit(actor_id,action,target,details) VALUES($1,'report_updated',$2,$3)`,[req.user.id,`report:${req.params.id}`,`Status: ${status}; válida: ${reportRow.is_valid}${note?`; Nota: ${note}`:''}`]);
    await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
  if(notification)await notifyUser(notification.userId,notification.type,notification.payload).catch(error=>console.warn('[moderation notification]',error.message));
  res.json({report:reportRow,sanction});
}));
app.patch('/api/admin/miraculous/:slug/holder', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  const base = MIRACULOUS_BY_SLUG.get(clean(req.params.slug,80));
  if (!base) return res.status(404).json({ error:'Miraculous oficial não encontrado.' });
  const userId = req.body.user_id == null || req.body.user_id === '' ? null : req.body.user_id;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (userId === null) {
      const removed = await client.query('UPDATE mf_miraculous_assignments SET is_active=FALSE WHERE miraculous_id=$1 AND is_active=TRUE RETURNING user_id', [base.id]);
      const affectedIds = removed.rows.map(row => String(row.user_id));
      if (affectedIds.length) {
        await client.query(`UPDATE mf_users SET miraculous=NULL,updated_at=NOW()
          WHERE id=ANY($1::bigint[]) AND miraculous=$2`, [affectedIds,base.slug]);
      }
      await client.query('COMMIT');
      await writeAdminAudit(req.user.id, 'miraculous_holders_cleared', `miraculous:${base.slug}`, `Todos os ${affectedIds.length} portadores foram removidos pelo painel.`);
      return res.json({ holders:[], removed_count:affectedIds.length });
    }
    if (!isId(userId)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error:'Conta de portador inválida.' });
    }
    const user = await client.query('SELECT id,nickname,username FROM mf_users WHERE id=$1 AND is_active=TRUE', [userId]);
    if (!user.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error:'Conta ativa não encontrada.' });
    }
    // A conta continua vinculada a uma única joia por vez, mas a joia pode ter
    // qualquer quantidade de contas associadas. Nunca desative os outros portadores.
    await client.query(`UPDATE mf_miraculous_assignments SET is_active=FALSE
      WHERE user_id=$1 AND miraculous_id<>$2 AND is_active=TRUE`, [userId,base.id]);
    await client.query(`INSERT INTO mf_miraculous_assignments(miraculous_id,user_id,holder_name,is_active)
      VALUES($1,$2,$3,TRUE) ON CONFLICT(miraculous_id,user_id)
      DO UPDATE SET holder_name=EXCLUDED.holder_name,is_active=TRUE`, [base.id,userId,user.rows[0].nickname || user.rows[0].username]);
    await client.query('UPDATE mf_users SET miraculous=$2,custom_miraculous_id=NULL,updated_at=NOW() WHERE id=$1', [userId,base.slug]);
    await client.query('COMMIT');
    await writeAdminAudit(req.user.id, 'miraculous_holder_added', `miraculous:${base.slug}`, `Portador ID ${userId} associado; os demais portadores foram preservados.`);
    const total = await q('SELECT COUNT(*)::int AS count FROM mf_miraculous_assignments WHERE miraculous_id=$1 AND is_active=TRUE', [base.id]);
    res.json({ holder:{ id:Number(userId), username:user.rows[0].nickname || user.rows[0].username }, holders_count:Number(total.rows[0].count) });
  } catch (error) {
    try { await client.query('ROLLBACK'); } catch {}
    throw error;
  } finally {
    client.release();
  }
}));
app.patch('/api/admin/miraculous/custom/:id', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error:'Identificador de Miraculous inválido.' });
  const name = clean(req.body.name,60);
  const sigil = clean(req.body.sigil,120) || '✧';
  const color = /^#[0-9a-f]{6}$/i.test(clean(req.body.accent_color,20)) ? clean(req.body.accent_color,20) : '#9b8cff';
  const kwami = clean(req.body.kwami_name,60);
  if (!name) return res.status(400).json({ error:'Informe o nome da joia.' });
  const result = await q(`UPDATE mf_miraculous SET name=$2,symbol=$3,color=$4,kwami_name=$5
    WHERE admin_id=$1 AND is_custom=TRUE RETURNING id,name,symbol,color,kwami_name`, [req.params.id,name,sigil,color,kwami]);
  if (!result.rowCount) return res.status(404).json({ error:'Miraculous personalizado não encontrado.' });
  await writeAdminAudit(req.user.id, 'custom_miraculous_updated', `custom-miraculous:${req.params.id}`, `Nome atualizado: ${name}`);
  res.json({ miraculous:mapCustomMiraculous(result.rows[0]) });
}));

// -----------------------------------------------------------------------------
// Socket.IO authentication and rooms
// -----------------------------------------------------------------------------
io.use(async (socket, next) => {
  try {
    const token = socket.handshake.auth?.token || String(socket.handshake.headers?.authorization || '').replace(/^Bearer\s+/i, '');
    const payload = verifyToken(token);
    if (payload.miradm_session === true) return next(new Error('Sessão MiraDM é exclusiva da central administrativa e não acessa realtime.'));
    const active = await q('SELECT id,username,role,creator_badge,must_change_password,is_active FROM mf_users WHERE id=$1', [payload.sub]);
    if (!active.rowCount || !active.rows[0].is_active || active.rows[0].must_change_password) return next(new Error('Não autorizado.'));
    let actingAdminId = null;
    if (payload.act_as_admin_id) {
      const actor = await q(`SELECT id,role,is_active FROM mf_users WHERE id=$1`, [payload.act_as_admin_id]);
      const official = await q(`SELECT id FROM mf_official_accounts WHERE id=$1 AND user_id=$2 AND is_active=TRUE`, [payload.official_account_id, payload.sub]);
      if (!actor.rowCount || !actor.rows[0].is_active || !['owner','creator','admin'].includes(actor.rows[0].role) || !official.rowCount) return next(new Error('Sessão de conta oficial revogada.'));
      actingAdminId = Number(actor.rows[0].id);
    }
    socket.user = { id:Number(active.rows[0].id), role:active.rows[0].role, actingAdminId };
    next();
  } catch { next(new Error('Não autorizado.')); }
});
io.on('connection', socket => {
  const userId = socket.user.id;
  socket.join(`user:${userId}`);
  q('UPDATE mf_users SET last_seen_at=NOW() WHERE id=$1',[userId]).catch(()=>{});
  io.emit('presence:update',{user_id:Number(userId),online:true,last_seen_at:nowIso()});
  socket.on('disconnect',()=>{for(const key of typingThrottle.keys())if(key.endsWith(`:${userId}`))typingThrottle.delete(key);const room=io.sockets.adapter.rooms.get(`user:${userId}`);if(!room||room.size===0){q("UPDATE mf_users SET last_seen_at=NOW()-INTERVAL '3 minutes' WHERE id=$1",[userId]).then(()=>io.emit('presence:update',{user_id:Number(userId),online:false,last_seen_at:nowIso()})).catch(()=>{});}});
  socket.on('game:watch', async ({ code } = {}, ack = () => {}) => {
    try {
      const bundle = await getRoomBundle(String(code || '').toUpperCase(), userId);
      if (!bundle || bundle.forbidden || !bundle.self.joined) return ack({ ok:false, error:'Você não está nesta sala.' });
      socket.join(`game:${bundle.room.code}`);
      ack({ ok:true, room:bundle });
    } catch { ack({ ok:false, error:'Não foi possível abrir a sala.' }); }
  });
  socket.on('game:heartbeat', async ({ code } = {}, ack = () => {}) => {
    const bundle = await getRoomBundle(String(code || '').toUpperCase(), userId).catch(() => null);
    if (bundle && !bundle.forbidden && bundle.self.joined) ack({ ok:true, at:nowIso() });
    else ack({ ok:false });
  });
  socket.on('conversation:watch', async ({ conversation_id } = {}, ack = () => {}) => {
    const member = await q('SELECT 1 FROM mf_conversation_participants WHERE conversation_id=$1 AND user_id=$2', [conversation_id, userId]).catch(() => ({rowCount:0}));
    if (!member.rowCount) return ack?.({ ok:false });
    socket.join(`conversation:${conversation_id}`);
    ack?.({ ok:true });
  });
  const emitTyping = async (payload, typing) => {
    const conversationId=String(payload?.conversation_id||'');
    if(!isId(conversationId))return;
    const member=await q('SELECT 1 FROM mf_conversation_participants WHERE conversation_id=$1 AND user_id=$2',[conversationId,userId]).catch(()=>({rowCount:0}));
    if(!member.rowCount)return;
    const now=Date.now(),key=`${conversationId}:${userId}`,last=typingThrottle.get(key)||0;
    if(typing&&now-last<500)return;
    typingThrottle.set(key,now);
    socket.to(`conversation:${conversationId}`).emit('conversation:typing',{conversation_id:Number(conversationId),user_id:Number(userId),typing:Boolean(typing),at:nowIso()});
  };
  socket.on('conversation:typing:start',payload=>emitTyping(payload,true));
  socket.on('conversation:typing:stop',payload=>emitTyping(payload,false));
  socket.on('direct-call:watch',async({call_id}={},ack=()=>{})=>{
    const member=await q(`SELECT 1 FROM mf_direct_calls WHERE id=$1 AND status IN ('ringing','accepted') AND (caller_id=$2 OR recipient_id=$2)`,[call_id,userId]).catch(()=>({rowCount:0}));
    if(!member.rowCount)return ack?.({ok:false,error:'Você não participa desta chamada.'});
    socket.join(`direct-call:${call_id}`);ack?.({ok:true});
  });
  socket.on('call:watch',async({call_id}={},ack=()=>{})=>{
    const member=await q(`SELECT 1 FROM mf_miraculous_calls c LEFT JOIN mf_miraculous_call_participants p ON p.call_id=c.id
      WHERE c.id=$1 AND c.status IN ('ringing','active') AND (c.caller_id=$2 OR p.user_id=$2)`,[call_id,userId]).catch(()=>({rowCount:0}));
    if(!member.rowCount)return ack?.({ok:false,error:'Você não participa desta chamada.'});
    socket.join(`call:${call_id}`);ack?.({ok:true});
  });
});

// 404 and error handler (stable JSON consumed by both apps)
app.use((req, res) => res.status(404).json({ error:'Rota não encontrada.', path:req.path, version:API_VERSION }));
app.use((error, _req, res, _next) => {
  const status = Number(error.status || error.statusCode || 500);
  if (status >= 500) console.error('[MiraFriends API]', error.message);
  res.status(status).json({ error: status >= 500 ? 'Erro interno do servidor.' : error.message, version:API_VERSION });
});

async function seedMiraculousCatalog() {
  for (const item of MIRACULOUS) {
    await q(`INSERT INTO mf_miraculous(id,name,symbol,color,kwami_name,is_custom)
      VALUES($1,$2,$3,$4,$5,FALSE) ON CONFLICT(id) DO NOTHING`, [item.id,item.name,item.symbol,item.color,item.kwami]);
  }
}
async function start() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await q(schema);
  await seedMiraculousCatalog();
  // Expira suspensões automáticas por denúncias sem depender de login do titular.
  setInterval(async()=>{
    try{
      const expired=await q(`UPDATE mf_users SET is_active=TRUE,suspended_until=NULL,suspension_reason='',suspension_source=NULL,updated_at=NOW()
        WHERE is_active=FALSE AND suspension_source='valid_reports' AND suspended_until IS NOT NULL AND suspended_until<=NOW() RETURNING id`);
      for(const row of expired.rows) await notifyUser(Number(row.id),'account_reactivated',{body:'Sua suspensão temporária terminou. Sua conta foi reativada automaticamente.'}).catch(()=>{});
    }catch(error){console.error('[moderation expiry]',error.message);}
  },60000).unref();
  // Expiração lógica e remoção posterior de Stories expirados; contas/posts/mensagens nunca são tocados.
  setInterval(() => q('DELETE FROM mf_stories WHERE expires_at<NOW()-INTERVAL \'7 days\'').catch(err => console.error('[stories cleanup]', err.message)), 6 * 60 * 60 * 1000).unref();
  setInterval(async()=>{try{const expired=await q("UPDATE mf_miraculous_calls SET status='missed',missed_at=NOW(),ended_at=NOW() WHERE status='ringing' AND missed_at IS NULL AND created_at<NOW()-INTERVAL '90 seconds' RETURNING id,caller_id");for(const call of expired.rows)await notifyUser(call.caller_id,'missed_call',{body:'Você perdeu uma chamada Miraculous.',call_id:call.id});}catch(error){console.error('[calls cleanup]',error.message);}},15000).unref();
  setInterval(async()=>{
    try{
      const expired=await q(`UPDATE mf_direct_calls SET status='missed',ended_at=NOW(),updated_at=NOW() WHERE status='ringing' AND created_at<NOW()-INTERVAL '90 seconds' RETURNING id,caller_id,recipient_id`);
      for(const call of expired.rows){
        io.to(`user:${call.caller_id}`).emit('direct-call:status',{call_id:call.id,status:'missed'});
        io.to(`user:${call.recipient_id}`).emit('direct-call:status',{call_id:call.id,status:'missed'});
        await notifyUser(Number(call.caller_id),'direct_call_missed',{body:'Sua chamada não foi atendida.',call_id:call.id}).catch(()=>{});
      }
    }catch(error){console.warn('[direct calls cleanup]',error.message);}
  },15000).unref();
  server.listen(PORT, '0.0.0.0', () => console.log(`MiraFriends Server API ${API_VERSION} online na porta ${PORT}`));
}
start().catch(error => { console.error('Falha ao iniciar MiraFriends Server:', error.message); process.exit(1); });

async function shutdown() {
  try { await new Promise(resolve => io.close(resolve)); } catch {}
  try { await pool.end(); } catch {}
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
