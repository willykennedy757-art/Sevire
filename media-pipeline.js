'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);

const ALLOWED_MEDIA_TYPES = new Set([
  'image/jpeg','image/png','image/webp','image/gif',
  'video/mp4','video/webm',
  'audio/webm','audio/ogg','audio/mpeg','audio/mp4','audio/wav','audio/aac','audio/3gpp'
]);

function hasMediaSignature(mime, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 8) return false;
  if (mime === 'image/jpeg') return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime === 'image/png') return buffer.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]));
  if (mime === 'image/gif') return ['GIF87a','GIF89a'].includes(buffer.subarray(0,6).toString('ascii'));
  if (mime === 'image/webp') return buffer.subarray(0,4).toString('ascii') === 'RIFF' && buffer.subarray(8,12).toString('ascii') === 'WEBP';
  if (mime === 'video/webm' || mime === 'audio/webm') return buffer.subarray(0,4).equals(Buffer.from([0x1a,0x45,0xdf,0xa3]));
  if (mime === 'audio/ogg') return buffer.subarray(0,4).toString('ascii') === 'OggS';
  if (mime === 'audio/wav') return buffer.subarray(0,4).toString('ascii') === 'RIFF' && buffer.subarray(8,12).toString('ascii') === 'WAVE';
  if (mime === 'audio/mpeg') return buffer.subarray(0,3).toString('ascii') === 'ID3' || (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0);
  if (mime === 'audio/aac') return buffer[0] === 0xff && (buffer[1] & 0xf6) === 0xf0;
  if (mime === 'video/mp4' || mime === 'audio/mp4' || mime === 'audio/3gpp') return buffer.subarray(4,8).toString('ascii') === 'ftyp';
  return false;
}

function parseDataUrl(dataUrl, maxBytes = 8 * 1024 * 1024) {
  if (!dataUrl) return null;
  const match = /^data:([a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(String(dataUrl));
  if (!match) throw Object.assign(new Error('Arquivo enviado em formato inválido.'), { status:400 });
  const buffer = Buffer.from(match[2].replace(/\s/g,''),'base64');
  if (!buffer.length || buffer.length > maxBytes) throw Object.assign(new Error('Arquivo vazio ou maior que o limite permitido.'), { status:413 });
  const mime = match[1].toLowerCase();
  if (!ALLOWED_MEDIA_TYPES.has(mime)) throw Object.assign(new Error('Tipo de arquivo não suportado.'), { status:415 });
  if (!hasMediaSignature(mime,buffer)) throw Object.assign(new Error('O conteúdo do arquivo não corresponde ao formato declarado.'), { status:415 });
  return { mime, buffer };
}

async function stripAudioAndTranscodeVideo(buffer, inputMime, options = {}) {
  if (!Buffer.isBuffer(buffer) || !inputMime?.startsWith('video/')) throw Object.assign(new Error('Vídeo de perfil inválido.'), { status:400 });
  const maxBytes = Number(options.maxBytes || 4 * 1024 * 1024);
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(),'mf-profile-video-'));
  const input = path.join(tmp,inputMime === 'video/webm' ? 'input.webm' : 'input.mp4');
  const output = path.join(tmp,'silent.mp4');
  try {
    await fs.writeFile(input,buffer,{mode:0o600});
    let ffmpegPath=options.ffmpegPath || '';
    if(!ffmpegPath){try{ffmpegPath=require('ffmpeg-static')||'';}catch{}}
    if(!ffmpegPath)ffmpegPath='ffmpeg';
    try {
      await execFileAsync(ffmpegPath,['-hide_banner','-loglevel','error','-y','-i',input,'-map','0:v:0','-an','-sn','-dn','-c:v','libx264','-preset','veryfast','-crf','28','-t','15','-movflags','+faststart',output],{timeout:45000,maxBuffer:2*1024*1024});
    } catch(error) {
      throw Object.assign(new Error('Não foi possível remover o áudio do vídeo. Configure FFmpeg no servidor antes de usar vídeos em avatares e banners.'),{status:503,cause:error});
    }
    const result=await fs.readFile(output);
    if(!result.length||result.length>maxBytes)throw Object.assign(new Error('O vídeo sem áudio ultrapassa o limite permitido após otimização.'),{status:413});
    if(result.subarray(4,8).toString('ascii')!=='ftyp')throw Object.assign(new Error('O FFmpeg produziu um vídeo MP4 inválido.'),{status:415});
    return result;
  } finally {
    await fs.rm(tmp,{recursive:true,force:true}).catch(()=>{});
  }
}

module.exports = { ALLOWED_MEDIA_TYPES, hasMediaSignature, parseDataUrl, stripAudioAndTranscodeVideo };
