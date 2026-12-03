#!/usr/bin/env python3
"""Where every neuron of the fly's brain sits, for the page to draw — 22 Oct 2026.

The positions are FlyWire's own annotations (github.com/flyconnectome/flywire_annotations,
`supplemental_files/Supplemental_file1_neuron_annotations.tsv`): one point per
neuron, in the dataset's nanometres. Its README asks that Schlegel et al. (2024)
and Dorkenwald et al. (2024) be cited; the page does.

The file is in the brain model's own neuron order (Completeness_783.csv), so an
index the brain reports (`brain.py`, `net`) is an index here.

    little-endian
    'FLYA'                    magic
    u32  n                    neurons
    f32  x0 x1 y0 y1 z0 z1    the box the coordinates were scaled into
    n x  u16 x, u16 y         frontal view: x left to right, y top to bottom
    n x  u8  z                depth, front to back
    n x  u8  kind             low 4 bits the super class (KINDS, 15 = no position),
                              high 4 bits a role: 1 sugar, 2 bitter, 3 MN9
    n x  u8  transmitter      FlyWire's predicted top transmitter (TRANSMITTERS), 0 unknown

    python3 scripts/fly/make-atlas.py <model dir> <annotations.tsv> media/fly/atlas.bin
"""
from __future__ import annotations

import struct
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).parent))
from brain import MN9, SUGAR, paper_bitter  # noqa: E402

# Read by `src/ui/flyNet.ts` in the same order.
KINDS = ['', 'optic', 'central', 'sensory', 'visual_projection', 'ascending', 'descending',
         'sensory_ascending', 'visual_centrifugal', 'motor', 'endocrine']
NO_POSITION = 15
TRANSMITTERS = ['', 'acetylcholine', 'glutamate', 'gaba', 'dopamine', 'serotonin', 'octopamine']


def main() -> None:
    model, ann, out = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
    ids = pd.read_csv(model / 'Completeness_783.csv', index_col=0).index
    a = pd.read_csv(ann, sep='\t', usecols=['root_id', 'pos_x', 'pos_y', 'pos_z', 'super_class', 'top_nt'])
    a = a.drop_duplicates('root_id').set_index('root_id').reindex(ids)

    have = a['pos_x'].notna().to_numpy()
    xyz = a[['pos_x', 'pos_y', 'pos_z']].to_numpy(dtype=np.float64)
    lo, hi = np.nanmin(xyz, axis=0), np.nanmax(xyz, axis=0)
    unit = np.where(have[:, None], (xyz - lo) / (hi - lo), 0)

    kind = np.array([KINDS.index(c) if c in KINDS else 0 for c in a['super_class'].fillna('')], dtype=np.uint8)
    kind[~have] = NO_POSITION
    where = {r: i for i, r in enumerate(ids)}
    for role, group in ((1, SUGAR), (2, paper_bitter(model)), (3, MN9)):
        for r in group:
            if r in where:
                kind[where[r]] |= role << 4

    body = bytearray(b'FLYA' + struct.pack('<I', len(ids)))
    body += struct.pack('<6f', lo[0], hi[0], lo[1], hi[1], lo[2], hi[2])
    body += np.round(unit[:, :2] * 65535).astype('<u2').tobytes()
    body += np.round(unit[:, 2] * 255).astype(np.uint8).tobytes()
    body += kind.tobytes()
    nt = [TRANSMITTERS.index(t) if t in TRANSMITTERS else 0 for t in a['top_nt'].fillna('')]
    body += np.array(nt, dtype=np.uint8).tobytes()
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(bytes(body))
    print(f'{len(ids):,} neurons, {int(have.sum()):,} placed, {len(body) / 1024:.0f} KB -> {out}')


if __name__ == '__main__':
    main()
