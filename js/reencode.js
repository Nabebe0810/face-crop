// 動画の上側（と下側）を、映像を書き直して切る。
// 表示範囲の書き換え（mp4crop.js）で上を切ると、Chrome が切る位置を無視して下を切ってしまう
// （2026-12-23 に確認。ffmpeg は正しく読む＝再生ソフトで残る側が変わる）。上を切るときだけ、ここで再圧縮する。
import { Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat, MovOutputFormat, Quality, VideoSample, VideoSampleSink, VideoSampleSource, MP4, QTFF }
  from '../vendor/mediabunny.min.mjs';

const QP = 18; // 見た目で元と区別しにくい細かさ。小さいほど高画質で大きくなる

// 画素を RGB に変えずに、残す範囲だけを写し取る（色が変わらない）
async function cropFrame(sample, rect) {
  const src = sample.toVideoFrame();
  try {
    const v = src.visibleRect;
    const r = { x: v.x + rect.x, y: v.y + rect.y, width: rect.width, height: rect.height };
    const meta = { timestamp: src.timestamp, duration: src.duration ?? undefined };
    if (src.format !== 'I420' && src.format !== 'NV12') return new VideoFrame(src, { ...meta, visibleRect: r, displayWidth: r.width, displayHeight: r.height });
    const buf = new Uint8Array(src.allocationSize({ rect: r }));
    const layout = await src.copyTo(buf, { rect: r });
    return new VideoFrame(buf, { ...meta, format: src.format, codedWidth: r.width, codedHeight: r.height, layout, colorSpace: src.colorSpace });
  } finally { src.close(); }
}

export async function reencode(info, { top, cut, mute }, onProgress) {
  if (!('VideoEncoder' in window && 'VideoDecoder' in window)) throw new Error('このブラウザでは上を切れません。Chrome・Edge・Safari の新しい版で開いてください（下を切る・音を消すはこのままでも使えます）。');
  const input = new Input({ source: new BlobSource(info.file), formats: [MP4, QTFF] });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (await track.hasHighDynamicRange()) throw new Error('HDR の動画は、上を切ると色が変わるため対応していません（下だけなら切れます）。');
    if (!await track.canDecode()) throw new Error('このブラウザでは、この動画の上を切れません（映像を読み取れない形式です）。');
    const height = info.height - top - cut, side = info.side === 1; // side：スマホの縦撮り。画面の上は、記録された映像の左にあたる
    const rect = side ? { x: top, y: 0, width: height, height: info.width } : { x: 0, y: top, width: info.width, height };
    const { averageBitrate } = await track.computePacketStats();
    const target = new BufferTarget();
    const output = new Output({ target, format: new (info.quicktime ? MovOutputFormat : Mp4OutputFormat)({ fastStart: 'in-memory' }) });
    const source = new VideoSampleSource({
      codec: 'avc', keyFrameInterval: 2,
      // 細かさを指定できないブラウザでは、元の 2 倍のビットレートで代える
      quality: new Quality({ quantizer: QP, bitrate: Math.round(Math.min(1e8, Math.max(4e6, averageBitrate * 2))) }),
    });
    output.addVideoTrack(source, { rotation: await track.getRotation() }); // 回転は元と同じ指定のまま残し、画素は回さない
    // 音は書き直さずに写す。時刻は映像と同じく元のまま
    const audio = mute || !info.sound.length ? null : await Conversion.init({ input, output, composable: true, showWarnings: false, trim: { start: 0 }, video: { discard: true } });
    if (audio?.discardedTracks.some((d) => d.track.type === 'audio')) throw new Error('この動画の音は残せない形式です。「音を消して保存」を選んでください。');
    await output.start();
    const total = await track.computeDuration();
    const video = async () => {
      for await (const s of new VideoSampleSink(track).samples(0)) {
        try {
          const out = new VideoSample(await cropFrame(s, rect), { timestamp: s.timestamp, duration: s.duration, rotation: 0 });
          try { await source.add(out); } finally { out.close(); }
          onProgress?.(Math.min(1, s.timestamp / total));
        } finally { s.close(); }
      }
      source.close();
    };
    try { await Promise.all([video(), audio?.execute()]); } catch (e) { await output.cancel().catch(() => {}); throw e; }
    await output.finalize();
    return { blob: new Blob([target.buffer], { type: info.file.type || 'video/mp4' }), width: info.width, height, top, cut, mute, reencoded: true };
  } finally { input.dispose(); }
}
