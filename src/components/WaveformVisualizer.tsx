import { useEffect, useRef } from 'react';
import type { PlaybackStatus } from '../audio/audioController';

interface WaveformVisualizerProps {
  analyser: AnalyserNode | null;
  status: PlaybackStatus;
}

export function WaveformVisualizer({ analyser, status }: WaveformVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    const dataArray = analyser ? new Uint8Array(analyser.frequencyBinCount) : new Uint8Array(32);

    const draw = () => {
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const barCount = 36;
      const gap = 3;
      const barWidth = Math.max(2, (width - gap * (barCount - 1)) / barCount);

      if (analyser && status === 'playing') {
        analyser.getByteFrequencyData(dataArray);
      }

      for (let i = 0; i < barCount; i++) {
        let amplitude = 0.08;
        if (status === 'playing' && analyser) {
          const binIdx = Math.min(dataArray.length - 1, Math.floor((i / barCount) * (dataArray.length * 0.65)));
          amplitude = Math.max(0.1, dataArray[binIdx] / 255);
        } else if (status === 'paused') {
          amplitude = 0.14;
        } else {
          // Subtle studio baseline contour
          amplitude = 0.08 + 0.05 * Math.sin(i * 0.55);
        }

        const barH = Math.max(3, amplitude * (height - 6));
        const x = i * (barWidth + gap);
        const y = (height - barH) / 2;

        ctx.fillStyle =
          status === 'playing'
            ? '#2563EB'
            : status === 'paused'
              ? '#D97706'
              : 'rgba(148, 163, 184, 0.35)';

        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barH, 2);
        ctx.fill();
      }

      if (status === 'playing') {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [analyser, status]);

  return (
    <canvas
      ref={canvasRef}
      width={280}
      height={36}
      className="h-9 w-full max-w-[280px] rounded-md bg-slate-100/80 px-2 dark:bg-slate-900/70"
      aria-label="Live studio audio waveform"
    />
  );
}
