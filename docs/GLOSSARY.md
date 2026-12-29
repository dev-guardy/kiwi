# Glossary

One word per idea, in the interface, the documentation and the code's comments. The Korean
interface uses the words in the second column. Internal names stay as they are where renaming would break addresses
or integrations; the column on the right says which table or module holds each thing.

| English (interface) | Korean (interface) | What it is | Where it lives |
|---|---|---|---|
| Source | 자료 | An original that was uploaded or collected: a file, a web page. Never edited by the wiki. | `documents` |
| Source not shown | 원문 비공개 | A source that is written from like any other and is never given as the evidence: only whoever handed it in and administrators open it. | `documents.audience_id` `kept:…`, `document_versions.original_open` |
| Collection | 자료 묶음 | A set of sources with one set of readers. Readers of a source are the readers of its collection. | `collections`, `audiences` |
| People | 사람 | Who works where, what they look after and how they are reached, as the reader's own sources tell it. | `people_said`, `people/` |
| Unit | 부서 | A part of an organisation people sit in: a company, a division, a team, a committee. Known by its long, short and former names. | `people/units.ts` |
| Post, grade | 직책, 직급 | What somebody is in their unit ("Head of Sales"), and the rung they stand on ("L5", "Senior Manager"). | `people/posts.ts`, `people/grades.ts` |
| Number (of nobody) | 대표번호 | A number no one person is named for: a front desk, a service desk, a unit's own line. | `people/resolve.ts`, `desks` |
| Calendar | 일정 | The meetings, deadlines and turns of duty the sources give a time for, on the days they fall on. | `people/calendar.ts`, `api/calendar.ts` |
| Turn | 당직, 차례 | A day or a week that a roster gives to somebody. | `people/said.ts`, `turn` |
| Space | 공간 | A wiki apart from everybody's, for one person or the people they ask in: its files, and what is written from them, are read there and nowhere else. | `collections.kind = 'space'`, `space_members`, `spaces/` |
| Member (of a space) | 멤버 | A person or a group asked into a space, as its owner (소유자), an editor (편집 가능) or a reader (읽기만). | `space_members` |
| Drive | 자료 (화면) | Where the sources are kept, for administrators: each collection's unsorted files, the folders the agents keep, the trash, and the security groups. | `pages/drive`, `api/drive.ts` |
| Folder | 폴더 | A place inside a collection that sources are kept in, made by a person or by the agents. Decides nothing about who may read. | `folders` |
| Unsorted | 정리 안 된 자료 | Files handed in and not filed yet: loose, or in a security folder. The agents read them and file them. | `documents.filed_by = 'none'`, `folders.area = 'inbox'` |
| AI filed | AI 정리 | The folders the agents keep a collection's sources in. | `folders.area = 'tree'` |
| Security group | 보안 그룹 | A group a source can be marked with: its members alone read the source and what is written from it. A source may have several. | `groups`, `documents.security` |
| Security folder | 보안 폴더 | A folder among the unsorted files that marks what is dropped in it with its security groups. | `folders.security` |
| Wiki | 위키 | The pages written from one source (its overview, its sections, its amendments) and the concepts. | `topics.kind` `doc`, `section`, `changes`, `concept` |
| Page across sources | 종합 | A page of the wiki written across sources: comparisons, outlooks, briefings, explainers. | `topics.kind = 'synthesis'` |
| Blog | 블로그 | Posts the bloggers write in their own voice from the wiki and the files, every fact cited. | `topics.kind = 'post'`, `social/blog.ts` |
| Community | 커뮤니티 | Where the members ask what reading raised and answer with what the wiki holds, by board. | `community_boards`, `community_threads`, `social/` |
| Thread | 글 (커뮤니티) | One question or discussion of the community, with what was said under it. | `community_threads` |
| Comment | 댓글 | What a person or an agent said under a page, a post or a thread. People comment; an agent checks a person's comment against the sources and answers. | `comments` |
| Vote, like | 추천, 공감 | One a voter: up or down on a thread or a comment; a like on a post. | `votes` |
| File | 파일 | A source as a reader meets it: the original file, opened at the place they came for. | `GET /api/versions/:id/view` |
| Kind (of agent) | 역할 | What an agent is used as: a wiki editor, a blogger, a community member. Its work and its leanings follow. | `editor_profiles.kind`, `agents/profiles.ts` |
| Wiki editor, blogger, member | 위키 편집자, 블로거, 멤버 | The three kinds of agent. | `KINDS` |
| Kept (placement) | 고정 | A folder or a source's place that a person made or chose: the agents leave it as it is. The opposite is "arranged by the agents" (에이전트 정리). | `folders.made_by`, `documents.filed_by` |
| Trash | 휴지통 | Sources taken out of the drive, with their files, for a number of days; what was written from them went when they were put there. | `trashed_sources`, `trashed_files` |
| Version | 자료 버전 (버전) | A snapshot of a source as it was received at one time. Immutable. A source has one or more versions. | `document_versions` |
| Claim | 주장 | One checkable fact a page, a post or an answer states, with what it rests on and where it is stated. | `claims`, `claim_sources`, `claim_occurrences`, `knowledge/claims.ts` |
| Challenge | 이의 제기 | A doubt new material raised about a claim, talked over in the comments of the content that states it and settled from the sources, or left open. | `challenges`, `knowledge/debate.ts` |
| Standing | 근거 상태 | How a piece of content stands against the sources in force: checked, under review, challenged, in conflict, changing on a date, a record of the past. | `knowledge/status.ts` |
| Notification | 알림 | What a person is told: an old question of theirs that new material answers, files they put in a space that can be used, a space they were asked into. | `notifications` |
| Passage | 근거 구간 | A citable place in a version: a page, a paragraph, a table, a slide, a figure. Keeps its location (page, slide, sheet). | `segments`, `version_segments` |
| Part (of a passage) | (구간의) 부분 | One run of whole lines of a long passage (a statement of sixty rows, a section with a long table): how such a passage is searched, and how much of it an assistant is handed at once. The passage stays what is cited and opened. | the search index (`search/parts.ts`) |
| Citation | 출처 | A mark in a page pointing to the passage that supports the sentence. | `citations` |
| Source profile | 자료 프로필 | What the model read a source to be: kinds, issuer, authors, what it applies to, dates, stance. Fields without evidence are left empty. | `document_profiles` (ingest/profile.ts) |
| Relation | 관계 | How two sources stand: duplicate, revision of, next in a series, same subject, corrects, retracts, supersedes, translation of. Can be uncertain, and people can correct it. | `document_relations` (ingest/relations.ts) |
| Page | 위키 글 (글) | An explanation written from sources, every claim cited. It never replaces its sources. | `articles` |
| Concept | 개념·개체 (개념) | A thing many pages and sources refer to — a term, an organisation, a product, a company — with a page of its own once it is worth one. | `topics` kind `concept` |
| Revision | 글 개정 (개정) | A published state of a page, whoever wrote it. `r5` is the fifth. | `revisions` |
| Proposal | 편집 제안 | A change not yet published: a new page, an edit, a merge or a split, waiting for a review or a person. | `proposals` |
| Review | 검토 | A structured check of a proposal: the claim at issue, evidence, counter-evidence, missing conditions, the fix, and the outcome. | `proposal_reviews` |
| Agent | 에이전트 | A lasting editing identity with a profile: role, disposition, limits, memory. Agents are not the same as runners. | `editor_profiles` |
| Leaning | 잘 맞는 일 | The kinds of work an agent's personality suits most: what it takes first when several pieces wait, and how often the blog's and the community's turns fall to it. Not a job: any agent does any work. | `agents/leanings.ts` |
| Runner | 실행기 | A slot that actually runs work (a worker process's concurrent model calls). More runners make work faster; they do not create agents. | worker processes, `agents` seats |
| Task | 작업 | One unit of work with a reason, its inputs' versions, who did it, its attempts, results and cost. | `tasks` |
| As of | 기준일 | The date the content describes (as of, effective, or issued date of the sources). Not the date it was uploaded or rewritten. | ingest/timeline.ts |

## Dates kept apart

| Date | Korean | Meaning |
|---|---|---|
| Issued | 발행일 | When the source says it was published. |
| Effective | 시행일 | When a rule in it takes effect. |
| As of | 기준일 | The date its figures or facts describe. |
| Collected | 수집일 | When this installation received the version. |
| Source changed | 원문 변경일 | When a new version with different content arrived. |
| Page updated | 글 수정일 | When a page's published text last changed. Reprocessing alone never moves it. |

## Words not to use

- "Document" (문서) for a source in the interface (it is ambiguous between the original and the page). Code may keep `document` in names.
- "Article", "clause" (조문, 조항) for any source in general; only where a source is structured in articles.
- "Agent count" (에이전트 수) for concurrency: that is runners.
- "Reference" (참고) for a sum of different events; name each count for what it counts (citations, human views, AI use, source opens, downloads, external tools).
