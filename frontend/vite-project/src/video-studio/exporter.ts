import {
  AudioSample, AudioSampleSource, BufferTarget, CanvasSource, EncodedAudioPacketSource, EncodedVideoPacketSource,
  Mp4OutputFormat, Output, StreamTarget, WavOutputFormat, WebMOutputFormat,
  canEncodeAudio, canEncodeVideo, type AudioEncodingConfig, type StreamTargetChunk, type VideoEncodingConfig,
} from 'mediabunny';
import { createCompositor } from './compositor';
import { audioSamples, codecConfigsMatch, openMedia, packetRange, samplePicture, videoSamples, type Media } from './media';
import { SECOND, atTime, clamp, outputDimensions, ratioFor, segmentsFor, sourceTime, type Asset, type Recipe, type Segment } from './recipe';
import type { ExportOptions } from './protocol';

type Report = (phase: string, progress?: number) => void;
const MEMORY_LIMIT = 128 * 1024 ** 2;
const BLOCK = 1024 ** 2;
const SAMPLE_RATE = 48_000;
const FPS = 30;

function formatFor(kind: ExportOptions['format']) {
  return kind === 'mp4' ? new Mp4OutputFormat({ fastStart: false })
    : kind === 'webm' ? new WebMOutputFormat()
      : new WavOutputFormat();
}

async function outputTarget(options: ExportOptions) {
  if (options.fileHandle) {
    const writable = await options.fileHandle.createWritable();
    const sink = new WritableStream<StreamTargetChunk>({
      write: (chunk) => writable.write(chunk),
      close: () => writable.close(),
      abort: (reason) => writable.abort(reason),
    });
    return { target: new StreamTarget(sink), blob: (_mime: string) => undefined, abort: () => writable.abort().catch(() => {}) };
  }
  const blocks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  const target = new StreamTarget(new WritableStream<StreamTargetChunk>({
    write({ data, position }) {
      const end = position + data.length;
      if (end > MEMORY_LIMIT) throw new Error('The download exceeded 128 MiB. Choose Save to disk or a smaller export.');
      for (let offset = 0; offset < data.length;) {
        const absolute = position + offset;
        const index = Math.floor(absolute / BLOCK);
        const within = absolute % BLOCK;
        const count = Math.min(BLOCK - within, data.length - offset);
        blocks[index] ??= new Uint8Array(BLOCK);
        blocks[index].set(data.subarray(offset, offset + count), within);
        offset += count;
      }
      length = Math.max(length, end);
    },
  }));
  return {
    target,
    blob: (mime: string) => new Blob(Array.from({ length: Math.ceil(length / BLOCK) }, (_, index) => {
      const size = Math.min(BLOCK, length - index * BLOCK);
      return blocks[index]?.subarray(0, size) ?? new Uint8Array(size);
    }), { type: mime }),
    abort: async () => { blocks.length = 0; },
  };
}

export async function usingMedia<T>(assets: Asset[], recipe: Recipe, task: (media: Map<string, Media>) => Promise<T>) {
  if (recipe.version !== 1 || !recipe.clips.length) throw new Error('Add footage to the timeline first.');
  const opened = new Map<string, Media>();
  try {
    for (const id of new Set(recipe.clips.map(({ assetId }) => assetId))) {
      const asset = assets.find((item) => item.id === id);
      if (!asset) throw new Error('A source video is missing.');
      opened.set(id, await openMedia(asset.file));
    }
    return await task(opened);
  } finally {
    opened.forEach(({ input }) => input.dispose());
  }
}

function coalesce(clips: Recipe['clips']) {
  const result: Recipe['clips'] = [];
  for (const clip of clips) {
    const previous = result.at(-1);
    if (previous && previous.assetId === clip.assetId && previous.out === clip.in) {
      result[result.length - 1] = { ...previous, out: clip.out };
    } else result.push(clip);
  }
  return result;
}

async function losslessPlan(media: Map<string, Media>, recipe: Recipe, options: ExportOptions) {
  const f = recipe.framing;
  const g = recipe.grade;
  if (options.format !== 'mp4' && options.format !== 'webm') throw new Error('Fast export supports MP4 and WebM.');
  const hasGrade = g.brightness || g.contrast || g.saturation || (g.look !== 'none' && g.intensity);
  if (f.aspect !== 'source' || f.rotation || f.flipX || f.flipY || hasGrade || recipe.overlays.length ||
      recipe.captions.length || recipe.clips.some(({ speed }) => speed !== 1) || (!recipe.audio.muted && recipe.audio.volume !== 1)) {
    throw new Error('This edit changes the picture, timing, or volume. Use Precise Export.');
  }
  const format = formatFor(options.format);
  const sequence = segmentsFor(coalesce(recipe.clips));
  const firstMedia = media.get(sequence[0].clip.assetId)!;
  const videoCodec = await firstMedia.video.getCodec();
  const keepAudio = !recipe.audio.muted && firstMedia.audio !== null;
  const audioCodec = keepAudio ? await firstMedia.audio!.getCodec() : null;
  const firstVideoConfig = await firstMedia.video.getDecoderConfig();
  const firstAudioConfig = keepAudio ? await firstMedia.audio!.getDecoderConfig() : null;
  if (!videoCodec || !firstVideoConfig || !format.getSupportedVideoCodecs().includes(videoCodec) ||
      (keepAudio && (!audioCodec || !firstAudioConfig || !format.getSupportedAudioCodecs().includes(audioCodec)))) {
    throw new Error('This container cannot copy the source codecs. Change the format or use Precise Export.');
  }
  const ranges = [];
  for (const segment of sequence) {
    const { clip } = segment;
    const source = media.get(clip.assetId)!;
    if (source.info.hdr || await source.video.getRotation() || await source.video.getFlip() ||
        source.info.width !== firstMedia.info.width || source.info.height !== firstMedia.info.height ||
        !codecConfigsMatch(firstVideoConfig, await source.video.getDecoderConfig()) ||
        (!recipe.audio.muted && (Boolean(source.audio) !== keepAudio ||
          !codecConfigsMatch(firstAudioConfig, await source.audio?.getDecoderConfig() ?? null)))) {
      throw new Error('The source tracks use different layouts, formats, or color metadata. Use Precise Export.');
    }
    const start = source.zero + clip.in / SECOND;
    const end = source.zero + clip.out / SECOND;
    ranges.push({
      segment, video: await packetRange(source.video, start, end, true),
      audio: keepAudio ? await packetRange(source.audio!, start, end, false) : null,
    });
  }
  return { format, ranges, videoCodec, audioCodec, firstVideoConfig, firstAudioConfig };
}

export async function checkLossless(assets: Asset[], recipe: Recipe, options: ExportOptions) {
  try {
    await usingMedia(assets, recipe, (media) => losslessPlan(media, recipe, options));
    return { allowed: true };
  } catch (error) {
    return { allowed: false, reason: error instanceof Error ? error.message : 'Could not verify the source packet boundaries.' };
  }
}

async function copyExport(media: Map<string, Media>, recipe: Recipe, options: ExportOptions, report: Report) {
  const plan = await losslessPlan(media, recipe, options);
  const target = await outputTarget(options);
  const output = new Output({ format: plan.format, target: target.target });
  try {
    const video = new EncodedVideoPacketSource(plan.videoCodec);
    const audio = plan.audioCodec ? new EncodedAudioPacketSource(plan.audioCodec) : null;
    output.addVideoTrack(video);
    if (audio) output.addAudioTrack(audio);
    await output.start();
    const total = plan.ranges.at(-1)!.segment.end;
    await Promise.all([
      (async () => {
        let lastUpdate = 0;
        for (const { segment, video: range } of plan.ranges) {
          for await (const packet of range.sink.packets(range.first, range.last)) {
            const time = Math.max(0, packet.timestamp - range.start) + segment.start / SECOND;
            await video.add(packet.clone({ timestamp: time }), { decoderConfig: plan.firstVideoConfig });
            if (time - lastUpdate > .15) {
              report('Copying media packets', Math.min(.97, time * SECOND / total));
              lastUpdate = time;
            }
          }
        }
        video.close();
      })(),
      (async () => {
        if (!audio || !plan.firstAudioConfig) return;
        for (const { segment, audio: range } of plan.ranges) {
          if (!range) continue;
          for await (const packet of range.sink.packets(range.first, range.last)) {
            await audio.add(packet.clone({ timestamp: Math.max(0, packet.timestamp - range.start) + segment.start / SECOND }),
              { decoderConfig: plan.firstAudioConfig });
          }
        }
        audio.close();
      })(),
    ]);
    report('Finalizing download', .98);
    await output.finalize();
    return target.blob(await output.getMimeType());
  } catch (error) {
    await output.cancel().catch(() => {});
    await target.abort();
    throw error;
  }
}

function makeAudio(sample: Float32Array<ArrayBuffer>, start: number, source: AudioSampleSource) {
  const frame = new AudioSample({ data: sample, format: 'f32', numberOfChannels: 2, sampleRate: SAMPLE_RATE, timestamp: start / SAMPLE_RATE });
  return source.add(frame).finally(() => frame.close());
}

async function encodeAudio(sequence: Segment[], media: Map<string, Media>, source: AudioSampleSource, volume: number, report?: Report) {
  let cursor = 0;
  const total = sequence.at(-1)!.end;
  async function pad(to: number) {
    while (cursor < to) {
      const size = Math.min(to - cursor, 4096);
      await makeAudio(new Float32Array(size * 2), cursor, source);
      cursor += size;
    }
  }
  for (const { clip, start, end } of sequence) {
    const mediaSource = media.get(clip.assetId)!;
    const sink = audioSamples(mediaSource);
    const sourceStart = mediaSource.zero + clip.in / SECOND;
    const sourceEnd = mediaSource.zero + clip.out / SECOND;
    const startFrame = Math.round(start * SAMPLE_RATE / SECOND);
    const endFrame = Math.round(end * SAMPLE_RATE / SECOND);
    if (sink) {
      for await (const sample of sink.samples(sourceStart - .1, sourceEnd)) {
        try {
          const offset = (sample.timestamp - sourceStart) / clip.speed;
          const from = Math.max(startFrame, startFrame + Math.round(offset * SAMPLE_RATE), cursor);
          const to = Math.min(endFrame, startFrame + Math.round((offset + sample.duration / clip.speed) * SAMPLE_RATE));
          if (to <= from) continue;
          const data = new Float32Array(sample.allocationSize({ format: 'f32', planeIndex: 0 }) / 4);
          sample.copyTo(data, { format: 'f32', planeIndex: 0 });
          await pad(from);
          for (; cursor < to;) {
            const frames = Math.min(to - cursor, 4096);
            const output = new Float32Array(frames * 2);
            const { numberOfChannels: channels, numberOfFrames, sampleRate } = sample;
            for (let index = 0; index < frames; index++) {
              const position = clamp((((cursor + index - startFrame) / SAMPLE_RATE - offset) * clip.speed) * sampleRate, 0, numberOfFrames - 1);
              const left = Math.floor(position);
              const fraction = position - left;
              const right = Math.min(left + 1, numberOfFrames - 1);
              for (let channel = 0; channel < 2; channel++) {
                const ch = Math.min(channel, channels - 1);
                const low = data[left * channels + ch];
                output[index * 2 + channel] = (low + (data[right * channels + ch] - low) * fraction) * volume;
              }
            }
            await makeAudio(output, cursor, source);
            cursor += frames;
          }
        } finally { sample.close(); }
      }
    }
    await pad(endFrame);
    report?.('Encoding audio', Math.min(.97, end / total));
  }
  source.close();
}

async function encoderConfig(width: number, height: number, kind: 'mp4' | 'webm', preset: ExportOptions['preset'], audio?: AudioEncodingConfig) {
  const bitrate = Math.round(width * height * ({ small: .055, balanced: .105, quality: .18 }[preset]) * FPS);
  const codecs = kind === 'mp4' ? ['avc'] as const : ['vp9', 'vp8'] as const;
  if (audio && !await canEncodeAudio(audio.codec, { bitrate: 128_000, sampleRate: SAMPLE_RATE, numberOfChannels: 2 })) {
    throw new Error(kind === 'mp4' ? 'This browser cannot encode AAC. Try WebM or export a muted MP4.' : 'This browser cannot encode Opus. Try MP4 or export without audio.');
  }
  for (const codec of codecs) {
    for (const hint of ['prefer-hardware', 'no-preference'] as const) {
      const config: VideoEncodingConfig = { codec, bitrate, hardwareAcceleration: hint, latencyMode: 'quality' };
      if (!await canEncodeVideo(codec, { width, height, bitrate, frameRate: FPS, hardwareAcceleration: hint })) continue;
      const output = new Output({ format: formatFor(kind), target: new BufferTarget() });
      try {
        const trialCanvas = new OffscreenCanvas(width, height);
        const context = trialCanvas.getContext('2d', { alpha: false })!;
        context.fillStyle = '#171a20';
        context.fillRect(0, 0, width, height);
        const trialVideo = new CanvasSource(trialCanvas, config);
        const trialAudio = audio ? new AudioSampleSource(audio) : null;
        output.addVideoTrack(trialVideo, { frameRate: FPS });
        if (trialAudio) output.addAudioTrack(trialAudio);
        await output.start();
        await Promise.all([
          (async () => {
            for (let frame = 0; frame < 4; frame++) await trialVideo.add(frame / FPS, 1 / FPS);
            trialVideo.close();
          })(),
          (async () => {
            if (!trialAudio) return;
            await makeAudio(new Float32Array(2 * SAMPLE_RATE / 5), 0, trialAudio);
            trialAudio.close();
          })(),
        ]);
        await output.finalize();
        return config;
      } catch {
        await output.cancel().catch(() => {});
      }
    }
  }
  throw new Error('This export profile could not start on your device. Try a lower resolution or switch between MP4 and WebM.');
}

function* frameTimes(segment: Segment, fps: number) {
  for (let frame = 0; ; frame++) {
    const time = segment.start + Math.round(frame * SECOND / fps);
    if (time >= segment.end) return;
    yield time;
  }
}

async function renderVideo(
  sequence: Segment[], media: Map<string, Media>, recipe: Recipe, canvas: OffscreenCanvas, fps: number,
  consume: (time: number, duration: number) => Promise<void>, report: Report,
) {
  const compositor = createCompositor(canvas);
  const total = sequence.at(-1)!.end;
  let lastUpdate = 0;
  try {
    for (const segment of sequence) {
      const source = media.get(segment.clip.assetId)!;
      const times = frameTimes(segment, fps);
      const timestamps = function* () {
        for (const time of frameTimes(segment, fps)) yield source.zero + sourceTime(segment, time) / SECOND;
      };
      for await (const sample of videoSamples(source).samplesAtTimestamps(timestamps())) {
        const time = times.next().value;
        if (typeof time !== 'number') { sample?.close(); break; }
        if (sample) {
          try { compositor.draw(samplePicture(sample), recipe, time); }
          finally { sample.close(); }
        } else {
          const ctx = canvas.getContext('2d')!;
          ctx.fillStyle = 'black';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }
        await consume(time / SECOND, Math.min(1 / fps, (segment.end - time) / SECOND));
        if (time - lastUpdate >= SECOND / 8) {
          report('Rendering frames', Math.min(.97, time / total));
          lastUpdate = time;
        }
      }
    }
  } finally { compositor.dispose(); }
}

async function preciseExport(media: Map<string, Media>, recipe: Recipe, options: ExportOptions, report: Report) {
  const sequence = segmentsFor(recipe.clips);
  const total = sequence.at(-1)!.end;
  if (total > 20 * 60 * SECOND) throw new Error('Local precise exports are limited to 20 minutes per sequence.');
  const audioAvailable = [...media.values()].some(({ info }) => info.hasAudio);
  const wav = options.format === 'wav';
  if (wav && !audioAvailable) throw new Error('The sequence has no audio track to extract.');
  const kind = options.format === 'webm' ? 'webm' : 'mp4';
  const includeAudio = audioAvailable && (wav || !recipe.audio.muted);
  const audioConfig: AudioEncodingConfig | undefined = includeAudio ? (wav ? { codec: 'pcm-s16' } : { codec: kind === 'mp4' ? 'aac' : 'opus', bitrate: 128_000 }) : undefined;
  const primary = media.get(sequence[0].clip.assetId)!.info;
  const { width, height } = outputDimensions(ratioFor(recipe, primary), options.resolution);
  const videoConfig = wav ? null : await encoderConfig(width, height, kind, options.preset, audioConfig);
  const target = await outputTarget(options);
  const output = new Output({ format: formatFor(options.format), target: target.target });
  try {
    const canvas = videoConfig ? new OffscreenCanvas(width, height) : null;
    const video = canvas && videoConfig ? new CanvasSource(canvas, videoConfig) : null;
    const audio = audioConfig ? new AudioSampleSource(audioConfig) : null;
    // Cuts begin at their exact timeline times, including when a cut falls between 30 fps ticks.
    if (video) output.addVideoTrack(video);
    if (audio) output.addAudioTrack(audio);
    await output.start();
    await Promise.all([
      (async () => {
        if (!video || !canvas) return;
        await renderVideo(sequence, media, recipe, canvas, FPS, (time, duration) => video.add(time, duration), report);
        video.close();
      })(),
      audio ? encodeAudio(sequence, media, audio, recipe.audio.volume, wav ? report : undefined) : Promise.resolve(),
    ]);
    report('Finalizing download', .98);
    await output.finalize();
    return target.blob(await output.getMimeType());
  } catch (error) {
    await output.cancel().catch(() => {});
    await target.abort();
    throw error;
  }
}

async function imageExport(media: Map<string, Media>, recipe: Recipe, options: ExportOptions, report: Report) {
  const sequence = segmentsFor(recipe.clips);
  const primary = media.get(sequence[0].clip.assetId)!.info;
  const ratio = ratioFor(recipe, primary);
  const { width, height } = outputDimensions(ratio, options.format === 'gif' ? 270 : options.resolution);
  const canvas = new OffscreenCanvas(width, height);
  if (options.format === 'gif') {
    if (sequence.at(-1)!.end > 6 * SECOND) throw new Error('Trim the sequence or selected clip to 6 seconds for a GIF.');
    const { GIFEncoder, applyPalette, quantize } = await import('gifenc');
    const gif = GIFEncoder();
    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
    await renderVideo(sequence, media, recipe, canvas, 10, async (_time, duration) => {
      const pixels = context.getImageData(0, 0, width, height).data;
      const palette = quantize(pixels, 128);
      gif.writeFrame(applyPalette(pixels, palette), width, height, { palette, delay: Math.max(20, Math.round(duration * 1000)) });
    }, report);
    gif.finish();
    return new Blob([gif.bytes()], { type: 'image/gif' });
  }
  const segment = atTime(sequence, options.time)!;
  const source = media.get(segment.clip.assetId)!;
  const sample = await videoSamples(source).getSample(source.zero + sourceTime(segment, options.time) / SECOND);
  if (!sample) throw new Error('No frame is available at the playhead.');
  let compositor: ReturnType<typeof createCompositor> | undefined;
  try {
    compositor = createCompositor(canvas);
    compositor.draw(samplePicture(sample), recipe, options.time);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally { compositor?.dispose(); sample.close(); }
}

export async function exportMedia(assets: Asset[], recipe: Recipe, options: ExportOptions, report: Report) {
  report('Preparing media', 0);
  return usingMedia(assets, recipe, (media) => {
    if (options.format !== 'wav' && [...media.values()].some(({ info }) => info.hdr)) {
      throw new Error('Local picture export targets SDR. Use an SDR source for this milestone.');
    }
    if (options.mode === 'lossless') return copyExport(media, recipe, options, report);
    if (options.format === 'gif' || options.format === 'png') return imageExport(media, recipe, options, report);
    return preciseExport(media, recipe, options, report);
  });
}
