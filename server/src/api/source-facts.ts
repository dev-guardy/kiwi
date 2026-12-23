/**
 * What the page of a source shows about it beyond its editions and passages: who it is (title
 * as printed and as shown, the candidates a person may pick, each field as read and as a person
 * set it), what its profile says, its dates kept apart, how it stands to other sources the viewer
 * may read, and which of them it cites and is cited by. Part of GET /api/documents/:id (api/views.ts, loadDocument).
 */
import { nameShown, type Viewer } from '../auth/acl.ts';
import { type SourceIdentity, sourceIdentity, type Valued } from '../ingest/identity.ts';
import { currentProfile } from '../ingest/profile.ts';
import { documentRelations } from '../ingest/relations.ts';
import { sourceTimes } from '../ingest/timeline.ts';
import { citationsOf } from '../search/linked.ts';

export async function sourceFacts(viewer: Viewer, documentId: string) {
  const [identity, profile, times, relations, citations] = await Promise.all([
    sourceIdentity(documentId),
    currentProfile(documentId),
    sourceTimes(documentId),
    documentRelations(documentId, { viewer }),
    citationsOf(viewer, documentId),
  ]);
  return {
    identity: identity ? shownTo(viewer, identity) : null,
    profile: profile ?? null,
    times: times ?? null,
    citations,
    // Each relation as seen from this source: what the other source is to it ("corrected by", "next in the series").
    relations: relations.map((r) => {
      const outgoing = r.from.document_id === documentId;
      const other = outgoing ? r.to : r.from;
      return {
        id: r.id,
        kind: r.kind,
        status: r.status,
        // 'from': this source is the one the relation is said of (it corrects, it is the later edition); 'to': the other is.
        side: r.directed ? (outgoing ? 'from' : 'to') : null,
        other: { document_id: other.document_id, title: other.title },
        confidence: r.confidence,
        decided_by: r.decided_by,
        decided_at: r.updated_at,
        note: r.note,
        reasons: r.evidence.verdict?.reasons ?? null,
        rule: r.evidence.rule ?? null,
      };
    }),
  };
}

/** Who set each field, as far as this reader may be told: a guest learns that a person set it and when, not who (acl.ts, nameShown). */
function shownTo(viewer: Viewer, i: SourceIdentity): SourceIdentity {
  if (!viewer.guest) return i;
  const who = <T>(v: Valued<T>): Valued<T> =>
    v.by === 'person' ? { ...v, set_by: null, set_by_name: nameShown(viewer, v.set_by_name) } : v;
  return {
    ...i,
    title: { ...i.title, ...who(i.title) },
    issuer: who(i.issuer),
    authors: who(i.authors),
    issued: who(i.issued),
    effective: who(i.effective),
    as_of: who(i.as_of),
    subject: who(i.subject),
    kinds: who(i.kinds),
  };
}
