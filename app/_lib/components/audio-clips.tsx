"use client";

import { useEffect, useRef, useState } from "react";

type Clip = {
    src: string;
    label: string;
};

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * Several versions of the same passage. Switching rows keeps the playback
 * position, so the versions can be compared at the same bar. The clips are
 * expected to be cut to the same length.
 */
export default function AudioClips({ clips, caption }: { clips: Clip[]; caption?: string }) {
    const audios = useRef<(HTMLAudioElement | null)[]>([]);
    const [active, setActive] = useState(0);
    const [playing, setPlaying] = useState(false);
    const [time, setTime] = useState(0);
    const [duration, setDuration] = useState(0);

    // The metadata can arrive before hydration, when onLoadedMetadata is not attached yet.
    useEffect(() => {
        const first = audios.current[0];
        if (first && first.readyState >= 1) setDuration(first.duration);
    }, []);

    // Only one group on the page plays at a time.
    useEffect(() => {
        const onPlay = (e: Event) => {
            if (!audios.current.includes(e.target as HTMLAudioElement)) {
                audios.current.forEach((a) => a?.pause());
            }
        };
        document.addEventListener("play", onPlay, true);
        return () => document.removeEventListener("play", onPlay, true);
    }, []);

    const toggle = (i: number) => {
        const next = audios.current[i];
        if (!next) return;
        if (i === active && !next.paused) {
            next.pause();
            return;
        }
        if (i !== active) {
            audios.current[active]?.pause();
            next.currentTime = time;
            setActive(i);
        }
        next.play().catch(() => setPlaying(false));
    };

    const seek = (t: number) => {
        const audio = audios.current[active];
        if (audio) audio.currentTime = t;
        setTime(t);
    };

    return (
        <figure className="n-fig n-clips">
            {clips.map((clip, i) => {
                const on = playing && i === active;
                return (
                    <div key={clip.src}>
                        <button type="button" onClick={() => toggle(i)} aria-pressed={on} data-active={i === active || undefined}>
                            <svg viewBox="0 0 12 12" aria-hidden="true">
                                <path d={on ? "M2 1h3v10H2zM7 1h3v10H7z" : "M2 1l9 5-9 5z"} />
                            </svg>
                            {clip.label}
                        </button>
                        <audio
                            ref={(el) => { audios.current[i] = el; }}
                            src={clip.src}
                            preload="metadata"
                            onPlay={() => setPlaying(true)}
                            onPause={() => { if (audios.current.every((a) => !a || a.paused)) setPlaying(false); }}
                            onTimeUpdate={(e) => { if (i === active) setTime(e.currentTarget.currentTime); }}
                            onLoadedMetadata={(e) => { if (i === 0) setDuration(e.currentTarget.duration); }}
                            onEnded={() => { setPlaying(false); setTime(0); }}
                        />
                    </div>
                );
            })}
            <div className="n-clips-bar">
                <input
                    type="range"
                    min={0}
                    max={duration || 1}
                    step={0.1}
                    value={Math.min(time, duration || 1)}
                    onChange={(e) => seek(Number(e.target.value))}
                    aria-label="Seek"
                />
                <span>{clock(time)} / {clock(duration)}</span>
            </div>
            {caption && <figcaption>{caption}</figcaption>}
        </figure>
    );
}
