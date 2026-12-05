import {
  AudioSampleSink, BlobSource, EncodedPacketSink, Input, MATROSKA, MP4, QTFF, WEBM, VideoSampleSink,
  type EncodedPacket, type InputTrack,
} from 'mediabunny';
import { SECOND, type AssetInfo } from './recipe';
import type { Picture } from './compositor';

export async function openMedia(file: File) {
  const input = new Input({ source: new BlobSource(file, { maxCacheSize: 6 * 1024 ** 2 }), formats: [MP4, QTFF, WEBM, MATROSKA] });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error('This file does not contain a supported video track.');
    const audio = await input.getPrimaryAudioTrack();
    const [width, height, color, end, first] = await Promise.all([
      video.getDisplayWidth(), video.getDisplayHeight(), video.getColorSpace(), video.computeDuration(), input.getFirstTimestamp(),
    ]);
    const zero = Math.max(0, first);
    const duration = Math.round((end - zero) * SECOND);
    if (!Number.isSafeInteger(duration) || duration <= 0 || !width || !height) {
      throw new Error('The video has invalid dimensions or timing.');
    }
    const info: AssetInfo = { width, height, duration, hasAudio: Boolean(audio), hdr: ['pq', 'hlg'].includes(color.transfer ?? '') };
    return { input, video, audio, zero, info };
  } catch (error) {
    input.dispose();
    throw error;
  }
}

export type Media = Awaited<ReturnType<typeof openMedia>>;
export const videoSamples = (media: Media) => new VideoSampleSink(media.video);
export const audioSamples = (media: Media) => media.audio ? new AudioSampleSink(media.audio) : null;

export function samplePicture(sample: NonNullable<Awaited<ReturnType<VideoSampleSink['getSample']>>>): Picture {
  return { width: sample.displayWidth, height: sample.displayHeight, paint: (ctx, x, y, w, h) => sample.draw(ctx, x, y, w, h) };
}

const EPSILON = 2 / SECOND;
export function codecConfigsMatch(a: VideoDecoderConfig | AudioDecoderConfig | null, b: typeof a) {
  if (!a || !b) return a === b;
  const bytes = (value: AllowSharedBufferSource | undefined) => {
    if (!value) return new Uint8Array();
    return ArrayBuffer.isView(value)
      ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      : new Uint8Array(value);
  };
  const { description: left, ...leftConfig } = a;
  const { description: right, ...rightConfig } = b;
  const one = bytes(left);
  const two = bytes(right);
  return JSON.stringify(leftConfig) === JSON.stringify(rightConfig) && one.length === two.length &&
    one.every((value, index) => value === two[index]);
}

export type PacketRange = { sink: EncodedPacketSink; first: EncodedPacket; last: EncodedPacket | undefined; start: number; end: number };

export async function packetRange(track: InputTrack, start: number, end: number, video: boolean): Promise<PacketRange> {
  const sink = new EncodedPacketSink(track);
  const options = { metadataOnly: true };
  const boundary = async (time: number) => {
    // Verification needs packet bytes even though the iterator only needs boundary metadata.
    const packet = video
      ? await sink.getKeyPacket(time + EPSILON, { verifyKeyPackets: true })
      : await sink.getPacket(time + EPSILON, options);
    return packet && Math.abs(packet.timestamp - time) <= EPSILON ? packet : null;
  };
  const [first, endOfTrack, last] = await Promise.all([boundary(start), track.computeDuration(), boundary(end)]);
  if (!first || (!last && Math.abs(endOfTrack - end) > EPSILON)) {
    throw new Error(video ? 'A cut is between video keyframes. Snap the trim points or use Precise Export.'
      : 'A cut is between audio packet boundaries. Mute the audio for packet copy or use Precise Export.');
  }
  for await (const packet of sink.packets(first, last ?? undefined, options)) {
    if (packet.timestamp < start - EPSILON || packet.timestamp + packet.duration > end + EPSILON) {
      throw new Error('A cut crosses a packet dependency. Use Precise Export for this selection.');
    }
  }
  return { sink, first, last: last ?? undefined, start, end };
}

export async function nearestKeyframe(media: Media, at: number) {
  const sink = new EncodedPacketSink(media.video);
  const time = media.zero + at / SECOND;
  const before = await sink.getKeyPacket(time, { verifyKeyPackets: true });
  const after = before ? await sink.getNextKeyPacket(before, { verifyKeyPackets: true }) : await sink.getFirstKeyPacket({ verifyKeyPackets: true });
  const nearest = !after || (before && time - before.timestamp <= after.timestamp - time) ? before : after;
  return nearest ? Math.max(0, Math.round((nearest.timestamp - media.zero) * SECOND)) : at;
}

export async function adjacentFrame(media: Media, at: number, direction: -1 | 0 | 1) {
  const sink = new EncodedPacketSink(media.video);
  const time = media.zero + at / SECOND;
  const options = { metadataOnly: true };
  // Position the search in presentation order, including streams with reordered B-frames.
  const current = await sink.getPacket(time + (direction ? EPSILON : 0), options);
  if (!current) return 0;
  if (!direction) return Math.max(0, Math.round((current.timestamp - media.zero) * SECOND));
  if (direction === -1) {
    const previous = await sink.getPacket(current.timestamp - EPSILON, options);
    return previous ? Math.max(0, Math.round((previous.timestamp - media.zero) * SECOND)) : 0;
  }
  const following = await sink.getPacket(current.timestamp + Math.max(current.duration, EPSILON) + EPSILON, options);
  return following ? Math.max(at + 1, Math.round((following.timestamp - media.zero) * SECOND)) : at;
}
