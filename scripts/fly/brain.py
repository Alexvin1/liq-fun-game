#!/usr/bin/env python3
"""The fly's brain: the whole adult Drosophila connectome, run in short windows.

The model is Shiu et al., *A Drosophila computational brain model reveals
sensorimotor processing* (Nature, 2024) — github.com/philshiu/Drosophila_brain_model,
MIT — on FlyWire v783: 138,639 leaky integrate-and-fire neurons and 15.1M
connections. Nothing here changes the model. What differs is how it is driven:
the sensory input is a PoissonGroup whose rates are set before every window,
so one long-lived network can be told what it tastes, run for a fraction of a
second, and asked what it did — which is what trading live needs. model.py
builds a fresh network per trial instead.

Talks JSON lines over stdin/stdout, one window per line:

    in:  {"sweet": 90, "bitter": 0, "ms": 200}
    out: {"mn9": 31.7, "spikes": 3336, "wall_ms": 563, "net": "<base64>"}

`mn9` is the mean rate of the two MN9 motor neurons (proboscis extension) over
the window, in Hz. Measured on 22 Oct 2026 with 200 ms windows, twelve each:
sweet 90 Hz alone gave 18-48 Hz, sweet 150 Hz gave 53-75 Hz, and sweet 90 Hz
with bitter 200 Hz gave 0-15 Hz — every window of each separated from every
window of the others. That is the paper's own result (bitter suppresses the
proboscis response to sugar), and it is what the host reads as LONG and SHORT.

`net` is what the page draws (`decodeNet` in `src/ui/flyNet.ts` reads it):
every neuron that fired in the window and the strongest connections among
them. Measured the same day, 200 ms windows: 110-310 neurons fire, carrying
1,300-2,300 spikes, so the whole set fits in about a kilobyte.

    python3 scripts/fly/brain.py /path/to/Drosophila_brain_model
"""
from __future__ import annotations

import base64
import json
import re
import struct
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd
from brian2 import (Hz, Network, NeuronGroup, PoissonGroup, SpikeMonitor, Synapses,
                    defaultclock, mV, ms, prefs)

prefs.codegen.target = 'cython'

# What one window reports for drawing: at most this many neurons (the most
# active first) and this many connections among them.
FIRE_MAX = 1500
EDGE_MAX = 400

# FlyWire v783 IDs. The sugar and bitter gustatory receptor neurons are the
# paper's own lists (figures.ipynb, figure 3a) — 20 of each of its 21 still
# exist in v783. MN9 is the proboscis motor neuron, both sides.
SUGAR = [720575940624963786, 720575940630233916, 720575940637568838, 720575940638202345, 720575940617000768,
         720575940630797113, 720575940632889389, 720575940621754367, 720575940621502051, 720575940640649691,
         720575940639332736, 720575940616885538, 720575940639198653, 720575940620900446, 720575940617937543,
         720575940632425919, 720575940633143833, 720575940612670570, 720575940628853239, 720575940629176663,
         720575940611875570]
MN9 = [720575940660219265, 720575940618238523]


def paper_bitter(model: Path) -> list[int]:
    nb = json.loads((model / 'figures.ipynb').read_text())
    cell = ''.join(nb['cells'][23]['source'])
    return [int(x) for x in re.findall(r'\d{18}', re.search(r'neu_bitter\s*=\s*\[(.*?)\]', cell, re.S).group(1))]


def log(msg: str) -> None:
    print(msg, file=sys.stderr, flush=True)


def build(model: Path):
    comp = pd.read_csv(model / 'Completeness_783.csv', index_col=0)
    con = pd.read_parquet(model / 'Connectivity_783.parquet')
    idx = {f: i for i, f in enumerate(comp.index)}
    sugar = [idx[s] for s in SUGAR if s in idx]
    bitter = [idx[b] for b in paper_bitter(model) if b in idx]

    # The paper's constants, unchanged (model.py, default_params).
    p = dict(v_0=-52 * mV, v_rst=-52 * mV, v_th=-45 * mV, t_mbr=20 * ms, tau=5 * ms)
    neu = NeuronGroup(len(comp), '''dv/dt = (v_0 - v + g) / t_mbr : volt (unless refractory)
                                     dg/dt = -g / tau : volt (unless refractory)''',
                      method='linear', threshold='v > v_th', reset='v = v_rst; g = 0*mV',
                      refractory=2.2 * ms, namespace=p)
    neu.v = p['v_0']
    syn = Synapses(neu, neu, 'w : volt', on_pre='g += w', delay=1.8 * ms)
    syn.connect(i=con['Presynaptic_Index'].values, j=con['Postsynaptic_Index'].values)
    syn.w = con['Excitatory x Connectivity'].values * 0.275 * mV

    # One input per gustatory neuron, carrying the paper's Poisson kick
    # (w_syn x f_poi). Its rate is what the fly tastes.
    inputs = sugar + bitter
    src = PoissonGroup(len(inputs), rates=0 * Hz)
    drive = Synapses(src, neu, on_pre='v += 0.275*mV*250')
    drive.connect(i=np.arange(len(inputs)), j=np.array(inputs))
    mn9 = [idx[m] for m in MN9]
    # Counts per neuron and nothing else: a monitor that kept every spike time
    # would grow by ~7,000 a second of brain time and never stop.
    mon = SpikeMonitor(neu, record=False)
    net = Network(neu, syn, src, drive, mon)
    log(f'[brain] {len(comp):,} neurons, {len(con):,} connections, sugar {len(sugar)}, bitter {len(bitter)}')
    return net, src, mon, mn9, len(sugar), len(inputs), wiring(con, len(comp))


def wiring(con: pd.DataFrame, n: int):
    """Connections sorted by presynaptic neuron, with an index into them, so a
    window's outgoing edges are a slice per neuron rather than a scan of 15M."""
    pre = con['Presynaptic_Index'].to_numpy()
    order = np.argsort(pre, kind='stable')
    post = con['Postsynaptic_Index'].to_numpy()[order]
    w = con['Excitatory x Connectivity'].to_numpy()[order].astype(np.float32)
    start = np.searchsorted(pre[order], np.arange(n + 1))
    return start, post, w


def varint(n: int, out: bytearray) -> None:
    while n >= 0x80:
        out.append((n & 0x7F) | 0x80)
        n >>= 7
    out.append(n)


def net_of(fired: np.ndarray, counts: np.ndarray, wires) -> str:
    """The window as the page draws it, base64. Neurons by index, ascending, as
    deltas in varints; then a spike count each; then edges as two positions in
    that list, an inhibitory one marked by the top bit of the first."""
    start, post, w = wires
    if len(fired) > FIRE_MAX:
        keep = np.argsort(counts[fired], kind='stable')[-FIRE_MAX:]
        fired = np.sort(fired[keep])
    out = bytearray(struct.pack('<H', len(fired)))
    prev = 0
    for f in fired.tolist():
        varint(f - prev, out)
        prev = f
    out += np.minimum(counts[fired], 255).astype(np.uint8).tobytes()

    pos = np.full(len(start) - 1, -1, dtype=np.int32)
    pos[fired] = np.arange(len(fired), dtype=np.int32)
    lo, hi = start[fired], start[fired + 1]
    lens = hi - lo
    edges = b''
    n_edges = 0
    if lens.sum():
        src = np.repeat(np.arange(len(fired)), lens)
        k = np.arange(lens.sum()) - np.repeat(np.cumsum(lens) - lens, lens) + np.repeat(lo, lens)
        dst = pos[post[k]]
        both = dst >= 0
        src, dst, ww = src[both], dst[both], w[k][both]
        # Strongest by what actually crossed: the weight times the spikes sent.
        score = np.abs(ww) * counts[fired][src]
        top = np.argsort(score, kind='stable')[::-1][:EDGE_MAX]
        a = src[top].astype(np.uint16) | np.where(ww[top] < 0, 0x8000, 0).astype(np.uint16)
        b = dst[top].astype(np.uint16)
        n_edges = len(top)
        edges = np.stack([a, b], axis=1).astype('<u2').tobytes()
    out += struct.pack('<H', n_edges) + edges
    return base64.b64encode(bytes(out)).decode('ascii')


def main() -> None:
    t0 = time.time()
    net, src, mon, mn9, n_sugar, n_in, wires = build(Path(sys.argv[1]).resolve())
    rates = np.zeros(n_in)
    net.run(100 * ms)  # the first run compiles; get it out of the way before trading
    log(f'[brain] ready in {time.time() - t0:.0f} s')
    print(json.dumps({'ready': True}), flush=True)

    for line in sys.stdin:
        try:
            req = json.loads(line)
        except json.JSONDecodeError:
            continue
        rates[:n_sugar] = max(0.0, float(req.get('sweet', 0)))
        rates[n_sugar:] = max(0.0, float(req.get('bitter', 0)))
        src.rates = rates * Hz
        win = max(20.0, min(1000.0, float(req.get('ms', 200))))
        before = np.asarray(mon.count).copy()
        t_before = float(defaultclock.t / ms)
        w0 = time.time()
        net.run(win * ms)
        wall = (time.time() - w0) * 1000
        counts = np.asarray(mon.count) - before
        mn9_spikes = int(counts[mn9].sum())
        print(json.dumps({
            'mn9': round(mn9_spikes / len(mn9) / (win / 1000), 1),
            'spikes': int(counts.sum()),
            'wall_ms': round(wall),
            't_brain_ms': round(t_before + win),
            'net': net_of(np.flatnonzero(counts), counts, wires),
        }), flush=True)


if __name__ == '__main__':
    main()
