import { EMPTY, MAX_LAYERS, addLayer, addStroke, applyPreset, commit, removeLayer, strokePath, toFront, undo, updateLayer, type Edit } from '@/features/camera/layers';

describe('SKY Camera editor model', () => {
  it('adds, moves, clamps, reorders and removes layers', () => {
    let e: Edit = addLayer(EMPTY, { type: 'avatar', expression: 'wink' }, 'a');
    e = addLayer(e, { type: 'text', text: 'x'.repeat(200), colour: '#FFFFFF' }, 't');
    expect(e.layers.map((l) => l.id)).toEqual(['a', 't']);
    const t = e.layers[1]!;
    expect(t.type === 'text' && t.text.length).toBe(80);
    e = updateLayer(e, 'a', { x: 5, y: -2, scale: 99, rot: -90 });
    expect(e.layers[0]).toMatchObject({ x: 1, y: 0, scale: 4, rot: 270 });
    e = toFront(e, 'a');
    expect(e.layers.map((l) => l.id)).toEqual(['t', 'a']);
    e = applyPreset(e, 'a', 'bottom-right');
    expect(e.layers[1]).toMatchObject({ x: 0.76, y: 0.78, scale: 1, rot: 0 });
    e = removeLayer(e, 't');
    expect(e.layers.map((l) => l.id)).toEqual(['a']);
  });

  it('caps layers and strokes', () => {
    let e = EMPTY;
    for (let i = 0; i < MAX_LAYERS + 5; i++) e = addLayer(e, { type: 'sticker', stickerId: 'gn' }, `s${i}`);
    expect(e.layers).toHaveLength(MAX_LAYERS);
    expect(addStroke(EMPTY, { colour: '#fff', width: 4, points: [{ x: 0, y: 0 }] })).toBe(EMPTY);
    const s = addStroke(EMPTY, { colour: '#fff', width: 4, points: [{ x: -1, y: 0.5 }, { x: 0.5, y: 2 }] });
    expect(s.strokes[0]!.points).toEqual([{ x: 0, y: 0.5 }, { x: 0.5, y: 1 }]);
    expect(strokePath(s.strokes[0]!, 200, 100)).toBe('M0.0 50.0 L100.0 100.0');
  });

  it('undoes', () => {
    let h = { past: [] as Edit[], now: EMPTY };
    h = commit(h, addLayer(h.now, { type: 'avatar', expression: 'happy' }, 'a'));
    h = commit(h, updateLayer(h.now, 'a', { x: 0.2 }));
    expect(h.now.layers[0]!.x).toBe(0.2);
    h = undo(h);
    expect(h.now.layers[0]!.x).toBe(0.5);
    h = undo(undo(h));
    expect(h.now).toBe(EMPTY);
  });
});
