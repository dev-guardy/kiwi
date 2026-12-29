import { describe, expect, it } from 'vitest';
import { canSee, derivePermission, planVariants, shownOnly, type Viewer } from '../src/auth/acl.ts';

const viewer = (audiences: string[], clearance = 0): Viewer => ({
  userId: 'u',
  login: 'u',
  name: 'u',
  isAdmin: false,
  clearance,
  principals: [],
  audiences,
});

describe('permission of derived content', () => {
  it('requires every audience of every source (intersection)', () => {
    const p = derivePermission([
      { audience_id: 'aud_hr', level: 0 },
      { audience_id: 'aud_all', level: 1 },
    ]);
    expect(p.required_audiences).toEqual(['aud_all', 'aud_hr']);
    expect(p.level).toBe(1);
    expect(canSee(viewer(['aud_all', 'aud_hr'], 1), p)).toBe(true);
    expect(canSee(viewer(['aud_all'], 1), p)).toBe(false); // lacks one audience
    expect(canSee(viewer(['aud_all', 'aud_hr'], 0), p)).toBe(false); // clearance too low
  });

  it('fails closed when nothing says who may read', () => {
    expect(canSee(viewer(['aud_all'], 9), { required_audiences: [], level: 0 })).toBe(false);
  });

  it('gives an assistant no source that is not shown, whoever it reads for', () => {
    const source = { required_audiences: ['kept:u:aud_all'], level: 0 };
    const other = { required_audiences: ['aud_all'], level: 0 };
    for (const who of [viewer(['aud_all', 'kept:u:aud_all']), { ...viewer(['aud_all']), readsAll: true }]) {
      expect(canSee(who, source)).toBe(true);
      expect(canSee(shownOnly(who), source)).toBe(false);
      expect(canSee(shownOnly(who), other)).toBe(true);
    }
  });
});

describe('planVariants', () => {
  const sources = [
    { document_id: 'doc_public', audience_id: 'aud_all', level: 0 },
    { document_id: 'doc_hr', audience_id: 'aud_hr', level: 0 },
  ];
  const classes = [
    { audiences: ['aud_all'], clearance: 0, users: 90 },
    { audiences: ['aud_all', 'aud_hr'], clearance: 0, users: 10 },
  ];

  it('builds one article per class of reader, each from what that class may read', () => {
    const v = planVariants(sources, classes, 4);
    expect(v).toHaveLength(2);
    expect(v[0]).toMatchObject({ document_ids: ['doc_hr', 'doc_public'], required_audiences: ['aud_all', 'aud_hr'] });
    expect(v[1]).toMatchObject({ document_ids: ['doc_public'], required_audiences: ['aud_all'], users: 90 });
    // Nobody is shown an article built from a source they cannot read.
    for (const variant of v) {
      for (const c of classes) {
        if (!canSee(viewer(c.audiences, c.clearance), variant)) continue;
        for (const d of variant.document_ids)
          expect(c.audiences).toContain(sources.find((s) => s.document_id === d)!.audience_id);
      }
    }
  });

  it('always keeps the variant built from all evidence when capped', () => {
    const v = planVariants(sources, classes, 1);
    expect(v).toHaveLength(1);
    expect(v[0]!.document_ids).toEqual(['doc_hr', 'doc_public']);
  });
});
