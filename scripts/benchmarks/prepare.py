#!/usr/bin/env python3
"""Public benchmark datasets as files KiWi can ingest and question lists `cli eval rag import` can read.

    python3 scripts/benchmarks/prepare.py --download data/benchmarks/datasets data/benchmarks

With --download the datasets are fetched first from where their authors publish them (they are not part
of this repository; each has its own licence, named on its page):

  MultiHop-RAG   https://huggingface.co/datasets/yixuantt/MultiHopRAG      609 news articles, 2,556 multi-hop queries
  QuALITY        https://github.com/nyu-mll/quality                        dev: 115 long articles, 2,086 multiple-choice questions
  UltraDomain    https://huggingface.co/datasets/TommyChien/UltraDomain    "mix": 61 long contexts, 130 questions

Written under <out>:

  corpus/<collection>/*.md   one Markdown file per document: "# title", what is known of it, its text
  questions/<set>.json       mhr-main (150 of each query type), mhr-scale (the questions asked of a growing
                             index), quality (500 drawn at random), ud (all 130)
  manifest.json              which file is which document of which dataset

Collections: mhr-a, mhr-b, mhr-c (MultiHop-RAG's articles in three random thirds, so that the same questions
can be asked of 203, 406 and 609 of them), quality, ud. docs/COMPARISON.md says how they are ingested and run.

Standard library only. The datasets are read as data and nothing in them is run.
"""
import ast
import collections
import hashlib
import json
import os
import random
import re
import sys
import urllib.request

FILES = {
    'mhr/corpus.json': 'https://huggingface.co/datasets/yixuantt/MultiHopRAG/resolve/main/corpus.json',
    'mhr/MultiHopRAG.json': 'https://huggingface.co/datasets/yixuantt/MultiHopRAG/resolve/main/MultiHopRAG.json',
    'quality/dev.jsonl': 'https://raw.githubusercontent.com/nyu-mll/quality/main/data/v1.0.1/QuALITY.v1.0.1.htmlstripped.dev',
    'ud/mix.jsonl': 'https://huggingface.co/datasets/TommyChien/UltraDomain/resolve/main/mix.jsonl',
}

args = [a for a in sys.argv[1:] if a != '--download']
if len(args) != 2:
    sys.exit('usage: prepare.py [--download] <datasets dir> <out dir>')
src, out = args
if '--download' in sys.argv:
    for name, url in FILES.items():
        path = os.path.join(src, name)
        if os.path.exists(path):
            continue
        os.makedirs(os.path.dirname(path), exist_ok=True)
        print('fetching', url)
        with urllib.request.urlopen(url, timeout=300) as r, open(path + '.part', 'wb') as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
        os.replace(path + '.part', path)
# The seed the published question sets were drawn with (the project was called AIWiki then). Another seed draws other
# questions, and the figures in docs/COMPARISON.md would no longer be of the sets this script makes.
SEED = 'aiwiki-public-1'


def safe(name, limit=80):
    return re.sub(r'\s+', ' ', re.sub(r'[\\/:*?"<>|#%\n\r\t]', ' ', name)).strip()[:limit].strip() or 'untitled'


def write(collection, filename, text):
    d = os.path.join(out, 'corpus', collection)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, filename), 'w', encoding='utf-8') as f:
        f.write(text)


manifest = []


def listed(q):
    """A question as `cli eval rag import` reads it."""
    return {k: q[k] for k in ('id', 'question', 'answer', 'kind', 'tags', 'options', 'places') if k in q}

# ── MultiHop-RAG ──
corpus = json.load(open(os.path.join(src, 'mhr', 'corpus.json'), encoding='utf-8'))
queries = json.load(open(os.path.join(src, 'mhr', 'MultiHopRAG.json'), encoding='utf-8'))
order = list(range(len(corpus)))
random.Random(SEED + ':mhr-split').shuffle(order)
third = (len(corpus) + 2) // 3
part_of = {}
for rank, i in enumerate(order):
    part_of[i] = 'mhr-a' if rank < third else 'mhr-b' if rank < 2 * third else 'mhr-c'
file_of_title = {}
for i, a in enumerate(corpus):
    date = a['published_at'][:10]
    filename = f"{safe(a['source'], 40)} - {date} - {i + 1:04d}.md"
    body = a['body'].replace('\r\n', '\n').strip()
    head = [f"# {' '.join(a['title'].split())}", '', f"Source: {a['source']}", f"Published: {date}"]
    if a.get('author'):
        head.append(f"Author: {a['author']}")
    if a.get('category'):
        head.append(f"Category: {a['category']}")
    write(part_of[i], filename, '\n'.join(head) + '\n\n' + body + '\n')
    file_of_title[a['title']] = (filename, part_of[i])
    manifest.append({'dataset': 'multihop-rag', 'collection': part_of[i], 'file': filename, 'title': a['title'], 'source': a['source'], 'date': date})

KIND = {'inference_query': 'inference', 'comparison_query': 'comparison', 'temporal_query': 'temporal', 'null_query': 'null'}
mhr = []
for n, q in enumerate(queries):
    places = [{'file': file_of_title[e['title']][0], 'quote': ' '.join(e['fact'].split())} for e in q['evidence_list']]
    parts = sorted({file_of_title[e['title']][1] for e in q['evidence_list']})
    kind = KIND[q['question_type']]
    # A question the corpus does not answer ("Insufficient information.") is right when the answer says so.
    mhr.append({'id': f'mhr_{n + 1:04d}', 'question': q['query'].strip(), 'answer': '' if kind == 'null' else q['answer'].strip(), **({'kind': 'none'} if kind == 'null' else {}),
                'tags': [kind], 'type': kind, 'places': places, 'parts': parts})
# The main sample: 150 of each type, drawn once.
rng = random.Random(SEED + ':mhr-sample')
main = []
for t in ('inference', 'comparison', 'temporal', 'null'):
    of = [q for q in mhr if q['type'] == t]
    main += rng.sample(of, 150)
# The questions asked of a growing index: those whose every source lies in the first third, and as many again with no answer.
inside = [q for q in mhr if q['type'] != 'null' and q['parts'] == ['mhr-a']]
rng2 = random.Random(SEED + ':mhr-scale')
scale = (rng2.sample(inside, 200) if len(inside) > 200 else inside) + rng2.sample([q for q in mhr if q['type'] == 'null'], 40)
os.makedirs(os.path.join(out, 'questions'), exist_ok=True)
json.dump([listed(q) for q in main], open(os.path.join(out, 'questions', 'mhr-main.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
json.dump([listed(q) for q in scale], open(os.path.join(out, 'questions', 'mhr-scale.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

# ── QuALITY (dev) ──
arts = collections.OrderedDict()
for line in open(os.path.join(src, 'quality', 'dev.jsonl'), encoding='utf-8'):
    a = json.loads(line)
    e = arts.setdefault(a['article_id'], {**a, 'questions': []})
    e['questions'] += a['questions']
quality = []
for aid, a in arts.items():
    title = ' '.join(a['title'].split())
    filename = f"{safe(title, 60)} - {aid}.md"
    head = [f'# {title}', '', f"Author: {a['author']}"]
    if a.get('year'):
        head.append(f"Year: {a['year']}")
    write('quality', filename, '\n'.join(head) + '\n\n' + a['article'].replace('\r\n', '\n').strip() + '\n')
    manifest.append({'dataset': 'quality', 'collection': 'quality', 'file': filename, 'title': title, 'author': a['author']})
    for q in a['questions']:
        options = [' '.join(o.split()) for o in q['options']]
        # Asked of a whole library, a question says which piece it is about: the article is named, as a reader would name it.
        quality.append({'id': 'qual_' + hashlib.sha1(q['question_unique_id'].encode()).hexdigest()[:10], 'question': f"In \"{title}\" by {a['author']}: {' '.join(q['question'].split())}",
                        'options': options, 'answer': options[q['gold_label'] - 1], 'tags': ['hard' if q.get('difficult') else 'easy'], 'type': 'hard' if q.get('difficult') else 'easy', 'places': [{'file': filename}]})
rng3 = random.Random(SEED + ':quality-sample')
json.dump([listed(q) for q in rng3.sample(quality, 500)], open(os.path.join(out, 'questions', 'quality.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

# ── UltraDomain "mix" ──
items = [json.loads(line) for line in open(os.path.join(src, 'ud', 'mix.jsonl'), encoding='utf-8')]
ctx = collections.OrderedDict()
ud = []
for x in items:
    key = hashlib.sha1(x['context'].encode()).hexdigest()
    if key not in ctx:
        n = len(ctx) + 1
        filename = f'ultradomain-mix-{n:03d}.md'
        ctx[key] = filename
        # The contexts come without titles; a file is named by its place in the set, and its own first lines say the rest.
        write('ud', filename, f'# UltraDomain mix, document {n}\n\n' + x['context'].replace('\r\n', '\n').strip() + '\n')
        manifest.append({'dataset': 'ultradomain-mix', 'collection': 'ud', 'file': filename, 'origin': x['dataset']})
    # The answers come as a list, or as the text of one: read as a literal, never run.
    answers = x['answers'] if isinstance(x['answers'], list) else ast.literal_eval(x['answers']) if x['answers'].startswith('[') else [x['answers']]
    ud.append({'id': 'ud_' + x['_id'][:10], 'question': x['input'].strip(), 'answer': ' '.join(str(answers[0]).split()), 'tags': [x['dataset']], 'type': x['dataset'], 'places': [{'file': ctx[key]}]})
json.dump([listed(q) for q in ud], open(os.path.join(out, 'questions', 'ud.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
json.dump(manifest, open(os.path.join(out, 'manifest.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

print('files', collections.Counter(m['collection'] for m in manifest))
print('mhr main', collections.Counter(q['type'] for q in main), '| scale', collections.Counter(q['type'] for q in scale), 'of', len(inside), 'inside the first third')
print('quality sample', collections.Counter(q['tags'][0] for q in json.load(open(os.path.join(out, 'questions', 'quality.json')))), 'of', len(quality))
print('ud', len(ud), collections.Counter(q['type'] for q in ud))
