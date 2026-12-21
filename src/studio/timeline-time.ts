export const timecode = (value: number, fps = 30) => {
  const frames = Math.max(0, Math.round(value * fps));
  return `${Math.floor(frames / fps / 60).toString().padStart(2, '0')}:${(Math.floor(frames / fps) % 60).toString().padStart(2, '0')}:${(frames % fps).toString().padStart(2, '0')}`;
};

/** Keep the minute component when rounding reaches a whole minute. */
export const markerTimecode = (seconds: number, fps: number) => timecode(seconds, fps).replace(/^00:/, '');
