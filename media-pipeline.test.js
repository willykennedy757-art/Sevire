'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const execFileAsync=promisify(execFile);
const {parseDataUrl,stripAudioAndTranscodeVideo,hasMediaSignature}=require('./media-pipeline');
(async()=>{
  const png=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,0]);
  assert.equal(hasMediaSignature('image/png',png),true);
  assert.equal(hasMediaSignature('image/jpeg',png),false);
  assert.throws(()=>parseDataUrl(`data:image/jpeg;base64,${png.toString('base64')}`),/não corresponde/);
  assert.throws(()=>parseDataUrl('data:application/x-msdownload;base64,TVqQ'),/inválido|não suportado/);
  const ff=spawnSync(process.env.FFMPEG_PATH||'ffmpeg',['-version'],{stdio:'ignore'});
  if(ff.status!==0){console.log('SKIP ffmpeg media test: executable unavailable; server returns HTTP 503 for profile videos without FFmpeg.');return;}
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mf-media-test-'));
  const source=path.join(dir,'with-audio.mp4');
  const output=path.join(dir,'silent.mp4');
  try{
    await execFileAsync(process.env.FFMPEG_PATH||'ffmpeg',['-hide_banner','-loglevel','error','-y','-f','lavfi','-i','color=c=blue:s=160x120:d=0.5','-f','lavfi','-i','sine=frequency=880:duration=0.5','-shortest','-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac',source],{timeout:30000,maxBuffer:2*1024*1024});
    const sourceBuffer=await fs.readFile(source);
    const silent=await stripAudioAndTranscodeVideo(sourceBuffer,'video/mp4',{ffmpegPath:process.env.FFMPEG_PATH||'ffmpeg',maxBytes:2*1024*1024});
    await fs.writeFile(output,silent);
    const {stdout}=await execFileAsync('ffprobe',['-v','error','-show_entries','stream=codec_type','-of','csv=p=0',output],{timeout:15000,maxBuffer:256*1024});
    const streamTypes=stdout.trim().split(/\r?\n/).filter(Boolean);
    assert.ok(streamTypes.includes('video'),'transcoded profile must contain video');
    assert.ok(!streamTypes.includes('audio'),'transcoded profile must not contain an audio stream');
    console.log('OK media pipeline: valid signatures; ffmpeg output contains video and no audio stream.');
  }finally{await fs.rm(dir,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
