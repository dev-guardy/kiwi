import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import react from '@vitejs/plugin-react';
import { type Connect, defineConfig, type Plugin } from 'vite';

const API = process.env.KIWI_API ?? 'http://127.0.0.1:4100';

/**
 * In production the web server (nginx) asks the API for page addresses, so that an article
 * arrives as HTML with its title, description and text already in it, and falls back to the
 * bare app when the API has no page to give. The dev and preview servers do the same here,
 * so what a search engine would get can be looked at on a laptop. The API takes part once
 * WEB_SHELL_URL points at this server's /index.html; until then every page is the bare app.
 */
function pagesFromApi(): Plugin {
  const OWN = /^\/(?:(?:s\/[\w-]+\/)?api\/|index\.html$|src\/|assets\/|node_modules\/|@)/;
  const forward: Connect.NextHandleFunction = (req, res, next) => {
    const url = req.url ?? '/';
    // A page as Markdown or JSON (/a/<id>.md, /a/<id>.json, /w/<name>.md, or a page address asked for
    // with Accept: text/markdown) and llms.txt are the API's alone, and go with the Accept they came with.
    const data =
      /^\/(?:[aw]\/[^/?]+\.(?:md|json)(?:\?|$)|llms\.txt(?:\?|$))/.test(url) ||
      (/^\/a\//.test(url) && (req.headers.accept ?? '').includes('text/markdown'));
    const page =
      data ||
      req.headers['sec-fetch-dest'] === 'document' ||
      (req.headers.accept ?? '').includes('text/html') ||
      /^\/(?:robots\.txt|sitemap\.xml|sitemaps\/|og\/)/.test(url);
    if (req.method !== 'GET' || !page || OWN.test(url)) return next();
    fetch(API + url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
      headers: {
        accept: data ? (req.headers.accept ?? '*/*') : 'text/html',
        'x-forwarded-host': req.headers.host ?? '',
        // As nginx passes it on: a page as data is the reader's own, and the HTML, which is the guest's for everybody,
        // says whether somebody is signed in, so that the bar does not offer them to sign in while the app loads.
        ...(req.headers.cookie ? { cookie: req.headers.cookie } : {}),
        ...(req.headers['if-none-match'] ? { 'if-none-match': req.headers['if-none-match'] } : {}),
      },
    })
      .then(async (answer) => {
        // Not a page from the API (an older API, one without a shell, an error): the bare app.
        if (!data && !answer.headers.get('x-kiwi-page')) return next();
        res.statusCode = answer.status;
        for (const name of ['content-type', 'location', 'etag', 'cache-control', 'x-robots-tag', 'link', 'vary']) {
          const value = answer.headers.get(name);
          if (value) res.setHeader(name, value);
        }
        res.end(Buffer.from(await answer.arrayBuffer()));
      })
      .catch(() => next());
  };
  return {
    name: 'kiwi-pages-from-api',
    configureServer: (server) => void server.middlewares.use(forward),
    configurePreviewServer: (server) => void server.middlewares.use(forward),
  };
}

/**
 * The script that sets the theme and text size before the first paint (public/boot.js) is a
 * request that holds that paint back. In a build it is written into the page instead, and
 * its hash into `boot.sha256`, which the web image puts into the content security policy
 * (docker/web): the policy allows this one inline script and no other. The dev server has
 * no policy and keeps the file, so it can be edited and reloaded like any other.
 */
function bootInline(): Plugin {
  const TAG = '<script src="/boot.js"></script>';
  const code = readFileSync(new URL('./public/boot.js', import.meta.url), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('//'))
    .join('\n');
  if (code.includes('</script')) throw new Error('boot.js cannot be written into the page as it is');
  return {
    name: 'kiwi-boot-inline',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'boot.sha256',
        source: `sha256-${createHash('sha256').update(code).digest('base64')}\n`,
      });
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        if (!html.includes(TAG))
          throw new Error(`index.html no longer has ${TAG}; update bootInline() in vite.config.ts`);
        return html.replace(TAG, `<script>${code}</script>`);
      },
    },
  };
}

/**
 * The interface's words are a file per language, fetched by the app before it starts
 * (src/i18n/index.tsx). The built shell names each with `data-words="<locale>"`; the API,
 * writing a page into the shell, keeps the link of the deployment's language and drops the
 * others (server/src/api/seo.ts), so the words arrive beside the app's code, and only the
 * ones shown. The bare shell, which nginx sends when the API has no page, keeps them all.
 */
function wordsAhead(): Plugin {
  return {
    name: 'kiwi-words-ahead',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const links = Object.values(ctx.bundle ?? {}).flatMap((chunk) => {
          if (chunk.type !== 'chunk' || !chunk.facadeModuleId) return [];
          const locale = /[\\/]i18n[\\/]locales[\\/](\w+)\.ts$/.exec(chunk.facadeModuleId)?.[1];
          return locale
            ? [`<link rel="modulepreload" crossorigin href="/${chunk.fileName}" data-words="${locale}">`]
            : [];
        });
        if (links.length < 2) throw new Error('the words of each language are no longer files of their own');
        return html.replace('</head>', `  ${links.join('\n    ')}\n  </head>`);
      },
    },
  };
}

/**
 * The Latin letters and figures of the interface's face (Geist, docs/DESIGN.md), asked for with the page itself: every
 * page shows some, and found only once the stylesheet has been read, the first lines would be drawn in a fallback
 * and then move. The other scripts' files (Korean, Cyrillic) are left to be fetched when a page uses them.
 */
function faceAhead(): Plugin {
  return {
    name: 'kiwi-face-ahead',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const latin = Object.values(ctx.bundle ?? {}).find(
          (f) => f.type === 'asset' && /geist-latin-wght-normal[^/]*\.woff2$/.test(f.fileName),
        );
        if (!latin) throw new Error('the interface face is no longer a file of its own (geist-latin-wght-normal)');
        return html.replace(
          '</head>',
          `  <link rel="preload" as="font" type="font/woff2" crossorigin href="/${latin.fileName}">\n  </head>`,
        );
      },
    },
  };
}

/**
 * What each page of the app is made of beyond the entry: its own code, the code only it imports, and the style sheets
 * those carry (a list's rows are styled in social.css, not in the entry's sheet). Written into the shell as data, for
 * the API to put into each page it writes: the page's sheets as style sheets, so that what the server wrote is laid
 * out as the app will lay it out from the first paint (nothing moves when they arrive), and its code as modulepreload,
 * fetched with the page instead of after the entry has run (server/src/api/seo.ts, fillShell).
 */
function pagesAhead(): Plugin {
  return {
    name: 'kiwi-pages-ahead',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const bundle = ctx.bundle ?? {};
        const chunks = new Map(
          Object.values(bundle).flatMap((c) => (c.type === 'chunk' ? [[c.fileName, c] as const] : [])),
        );
        const entry = [...chunks.values()].find((c) => c.isEntry);
        if (!entry) throw new Error('no entry chunk to tell pages apart from');
        // What the entry brings with it is in the shell already.
        const inEntry = new Set<string>();
        const walk = (name: string, into: Set<string>) => {
          if (into.has(name)) return;
          into.add(name);
          for (const dep of chunks.get(name)?.imports ?? []) walk(dep, into);
        };
        walk(entry.fileName, inEntry);
        // A page's part that it loads by itself as soon as it is drawn, and that changes its height when it arrives: asked
        // for with the page, so that it is drawn before the app takes the page over and nothing under it moves.
        const ALSO: Record<string, RegExp> = { Home: /[\\/]office[\\/]HomeOffice\.tsx$/ };
        const pages: Record<string, { js: string[]; css: string[] }> = {};
        for (const c of chunks.values()) {
          const name = /[\\/]src[\\/]pages[\\/](?:drive[\\/])?(\w+)\.tsx$/.exec(c.facadeModuleId ?? '')?.[1];
          if (!name || !c.isDynamicEntry) continue;
          const own = new Set<string>();
          walk(c.fileName, own);
          const also = ALSO[name];
          const part = also && [...chunks.values()].find((x) => also.test(x.facadeModuleId ?? ''));
          if (part) walk(part.fileName, own);
          const js = [...own].filter((f) => !inEntry.has(f));
          const css = [
            ...new Set(
              js.flatMap((f) => [
                ...((chunks.get(f) as { viteMetadata?: { importedCss: Set<string> } })?.viteMetadata?.importedCss ??
                  []),
              ]),
            ),
          ];
          pages[name] = { js: js.map((f) => `/${f}`), css: css.map((f) => `/${f}`) };
        }
        if (!pages.Article || !pages.WikiHome) throw new Error('the pages are no longer files of their own');
        const data = JSON.stringify(pages).replace(/</g, '\\u003c');
        return html.replace('</head>', `  <script type="application/json" id="kiwi-pages">${data}</script>\n  </head>`);
      },
    },
  };
}

// The API runs as a separate process; the dev server forwards /api to it, and what is asked inside a space
// (/s/<id>/api), so the browser talks to one origin and the session cookie stays first-party.
const TO_API = '^/(?:s/[\\w-]+/)?api/';

export default defineConfig({
  plugins: [react(), pagesFromApi(), bootInline(), wordsAhead(), faceAhead(), pagesAhead()],
  server: {
    port: 3001,
    strictPort: true,
    host: '127.0.0.1',
    proxy: { [TO_API]: { target: API, changeOrigin: false } },
  },
  preview: { port: 3001, strictPort: true, host: '127.0.0.1', proxy: { [TO_API]: { target: API } } },
  build: {
    target: 'es2022',
    sourcemap: false,
    // Built again on every change (`vite build --watch` beside `vite preview`, to use the app at its real speed while
    // working on it): the files of the build before are kept, as the API's page shell (cached for a minute, seo.ts)
    // may still name them.
    emptyOutDir: process.env.KIWI_KEEP_DIST ? false : undefined,
    rolldownOptions: {
      output: {
        // pdf.js's worker is an `.mjs`, which nginx has no type for: sent as one, no browser runs it and no PDF opens.
        assetFileNames: ({ names }) =>
          names.some((n) => n.endsWith('.mjs')) ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]',
        // Libraries in files of their own, apart from the app's code: they change only when a
        // dependency is upgraded, so a release of the app leaves them in every browser's cache.
        // `react` is needed by every page and is fetched with the entry; the Markdown reader
        // and the differ are fetched with the first page that uses them (an article, an answer).
        // pdf.js is the largest of them and only a file's own page draws with it, as only an HWP
        // file is drawn in Nanum Myeongjo (184 @font-face rules): each in a chunk of its own, or
        // every article would fetch them with the Markdown reader.
        codeSplitting: {
          groups: [
            {
              name: 'react',
              test: /node_modules[\\/](?:\.pnpm[\\/])?(?:react|react-dom|react-router|react-router-dom|scheduler)[@\\/]/,
              priority: 30,
            },
            { name: 'pdf', test: /node_modules[\\/](?:\.pnpm[\\/])?pdfjs-dist[@\\/]/, priority: 25 },
            { name: 'hwp-fonts', test: /node_modules[\\/](?:\.pnpm[\\/])?@fontsource[+\\/]/, priority: 25 },
            { name: 'diff', test: /node_modules[\\/](?:\.pnpm[\\/])?diff[@\\/]/, priority: 20 },
            { name: 'markdown', test: /node_modules[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
});
