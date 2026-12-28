#!/usr/bin/env python3
"""Synthesises the game's three sounds into sounds/*.wav.

    tools/make-sounds.py

Nothing is sampled, so the files are tiny, original, and can be retuned here.
They are there to register a click and otherwise stay out of the way: a sharp
pencil making a dot on paper, with no note in it.

  line.wav   a brief, bright brush of noise, for a line
  cross.wav  the same, a little longer and duller, for a cross or a paint
  win.wav    two quiet plain notes, for the edge that closes the loop
"""

import math
import random
import struct
import wave
from pathlib import Path

RATE = 44100
OUT = Path(__file__).resolve().parent.parent / "sounds"
G4, C5 = 392.00, 523.25


def brush(seconds, decay, low, high, seed=3):
    """Unpitched: noise kept between two one-pole filters, dying fast.
    `high` takes the top off (smaller is duller); `low` removes what lies
    under the band (larger is thinner)."""
    rng = random.Random(seed)
    a = b = 0.0
    out = []
    for i in range(int(RATE * seconds)):
        t = i / RATE
        a += high * (rng.uniform(-1, 1) - a)
        b += low * (a - b)
        out.append(min(1.0, t / 0.0015) * math.exp(-t * decay) * (a - b))
    return out


def note(freq, seconds, attack=0.012):
    """A plain sine, eased in, gone by the end."""
    return [min(1.0, i / RATE / attack) * math.exp(-i / RATE * 5.0 / seconds) * math.sin(2 * math.pi * freq * i / RATE)
            for i in range(int(RATE * seconds))]


def mix(length, *placed):
    """Lay (start_seconds, samples) pairs into one buffer."""
    out = [0.0] * int(RATE * length)
    for start, samples in placed:
        at = int(RATE * start)
        for i, v in enumerate(samples):
            if at + i < len(out):
                out[at + i] += v
    return out


def write(name, samples, level):
    peak = max(abs(v) for v in samples) or 1.0
    # A short fade so no file ends on a click.
    tail = min(len(samples), int(RATE * 0.02))
    for i in range(tail):
        samples[-1 - i] *= i / tail
    with wave.open(str(OUT / name), "wb") as f:
        f.setnchannels(1)
        f.setsampwidth(2)
        f.setframerate(RATE)
        f.writeframes(b"".join(struct.pack("<h", int(32767 * level * v / peak)) for v in samples))


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    write("line.wav", brush(0.02, 220, 0.12, 0.6), 0.26)
    write("cross.wav", brush(0.028, 170, 0.07, 0.38, 5), 0.24)
    write("win.wav", mix(0.75, (0.0, note(G4, 0.5)), (0.14, note(C5, 0.6))), 0.24)
    print("sounds/: line.wav cross.wav win.wav")
