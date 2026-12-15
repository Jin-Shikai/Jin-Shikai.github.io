/* Notes site: reads posts/posts.json, renders posts/<slug>/<lang>.md on the right.
   Routes: #/<slug> (English), #/zh/<slug> (Chinese). No build step. */
(function () {
  'use strict';

  var UI = {
    en: {
      htmlLang: 'en',
      notes: 'Notes',
      skip: 'Skip to the note',
      published: 'Published',
      loading: 'Loading the note.',
      failed: 'The note did not load. Check your connection and reload the page.',
      missing: 'There is no note at this address. Pick one from the list.',
      empty: 'No notes yet.'
    },
    zh: {
      htmlLang: 'zh-CN',
      notes: '文章',
      skip: '跳到正文',
      published: '发布日期',
      loading: '正在加载文章。',
      failed: '文章没有加载出来。请检查网络后刷新页面。',
      missing: '这个地址下没有文章。请从目录里选一篇。',
      empty: '还没有文章。'
    }
  };

  var SITE_NAME = 'Shikai Jin';
  var PREF_KEY = 'notes.lang';

  var el = {
    note: document.getElementById('note'),
    main: document.getElementById('article'),
    list: document.getElementById('post-list'),
    toc: document.getElementById('toc'),
    tocLabel: document.getElementById('toc-label'),
    tocToggle: document.getElementById('toc-toggle'),
    siteName: document.getElementById('site-name'),
    langLinks: document.querySelectorAll('#lang-switch a'),
    skip: document.querySelector('.skip'),
    description: document.querySelector('meta[name="description"]')
  };

  var posts = [];
  var bodies = {};          // "slug/lang" -> rendered HTML
  var current = { slug: null, lang: null };
  var requestId = 0;

  /* ---------- helpers ---------- */

  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function pick(value, lang) {
    if (value && typeof value === 'object') return value[lang] || value.en || '';
    return value || '';
  }

  function title(post, lang) {
    var t = pick(post.title, lang);
    return lang === 'en' ? smart(t, false) : t;
  }

  function readPref() {
    try { return localStorage.getItem(PREF_KEY) === 'zh' ? 'zh' : null; } catch (e) { return null; }
  }
  function writePref(lang) {
    try { localStorage.setItem(PREF_KEY, lang); } catch (e) { /* private mode */ }
  }

  function href(slug, lang) {
    return '#/' + (lang === 'zh' ? 'zh/' : '') + (slug || '');
  }

  function parseRoute() {
    var parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
    var lang = null;
    if (parts[0] === 'zh' || parts[0] === 'en') lang = parts.shift();
    if (!lang) lang = location.hash ? 'en' : (readPref() || 'en');
    return { lang: lang, slug: parts[0] ? decodeURIComponent(parts[0]) : null };
  }

  function formatDate(iso, lang) {
    var d = new Date(iso + 'T00:00:00Z');
    if (isNaN(d)) return iso;
    if (lang === 'zh') {
      return d.getUTCFullYear() + ' 年 ' + (d.getUTCMonth() + 1) + ' 月 ' + d.getUTCDate() + ' 日';
    }
    return new Intl.DateTimeFormat('en-GB', {
      year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC'
    }).format(d);
  }

  /* Curly quotes and apostrophes for English text, so the Markdown can stay ASCII.
     `glued` says whether the text continues an inline element (closing-quote position). */
  function smart(text, glued) {
    return text.replace(/["']/g, function (ch, i) {
      var prev = i > 0 ? text.charAt(i - 1) : (glued ? 'x' : ' ');
      var opening = /[\s(\[{\u2014\u2013-]/.test(prev);
      if (ch === '"') return opening ? '\u201c' : '\u201d';
      return opening ? '\u2018' : '\u2019';
    });
  }

  function smartenTree(root) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        return n.parentElement.closest('code, pre, kbd, samp')
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (n) {
      if (/["']/.test(n.nodeValue)) n.nodeValue = smart(n.nodeValue, !!n.previousSibling);
    });
  }

  /* ---------- markdown ---------- */

  hljs.registerLanguage('mlir', function (h) {
    return {
      name: 'MLIR',
      contains: [
        h.COMMENT('//', '$'),
        { className: 'string', begin: '"', end: '"', contains: [{ begin: /\\./ }] },
        { className: 'variable', begin: /%[\w.$-]+(?:#\d+)?/ },
        { className: 'symbol', begin: /\^[\w.$-]+/ },
        { className: 'title', begin: /@[\w.$-]+/ },
        { className: 'meta', begin: /#[\w.$-]+/ },
        { className: 'type', begin: /![\w.$-]+/ },
        { className: 'keyword', begin: /\b[a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)+\b/ }
      ]
    };
  });

  marked.use({
    gfm: true,
    renderer: {
      code: function (token) {
        var lang = (token.lang || '').trim().split(/\s+/)[0].toLowerCase();
        var known = lang && hljs.getLanguage(lang);
        var html = known
          ? hljs.highlight(token.text, { language: lang, ignoreIllegals: true }).value
          : esc(token.text);
        var label = lang && lang !== 'text' ? '<span class="code-lang">' + esc(lang) + '</span>' : '';
        return '<figure class="code">' + label + '<pre><code>' + html + '</code></pre></figure>\n';
      }
    }
  });

  /* Images: paths are relative to the note's folder, and an image with a title
     becomes a figure with that title as its caption. Local SVG files are inlined,
     so they pick up the page's fonts, colours and language. */
  function figures(box, slug, lang) {
    var jobs = [];
    box.querySelectorAll('img').forEach(function (img) {
      var src = img.getAttribute('src') || '';
      if (!/^([a-z]+:|\/)/i.test(src)) {
        src = 'posts/' + encodeURIComponent(slug) + '/' + src;
        img.setAttribute('src', src);
      }
      var fig = document.createElement('figure');
      fig.className = 'fig';
      var frame = document.createElement('div');
      frame.className = 'fig-frame';
      fig.appendChild(frame);
      if (img.title) {
        var cap = document.createElement('figcaption');
        cap.innerHTML = marked.parseInline(img.title);
        if (lang === 'en') smartenTree(cap);
        fig.appendChild(cap);
        img.removeAttribute('title');
      }
      var host = img.parentNode;
      var alone = host.tagName === 'P' && host.childNodes.length === 1;
      (alone ? host : img).replaceWith(fig);
      frame.appendChild(img);

      if (/\.svg$/i.test(src) && !/^[a-z]+:/i.test(src)) {
        jobs.push(fetch(src).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.text();
        }).then(function (text) {
          var svg = new DOMParser().parseFromString(text, 'image/svg+xml').documentElement;
          if (svg.nodeName !== 'svg') return;
          svg.setAttribute('role', 'img');
          if (img.alt) svg.setAttribute('aria-label', img.alt);
          img.replaceWith(document.importNode(svg, true));
        }).catch(function () { /* keep the <img> */ }));
      }
    });
    return Promise.all(jobs);
  }

  function renderMarkdown(src, lang, slug) {
    var box = document.createElement('div');
    box.innerHTML = marked.parse(src);
    if (lang === 'en') smartenTree(box);
    box.querySelectorAll('table').forEach(function (t) {
      var wrap = document.createElement('div');
      wrap.className = 'table-wrap';
      t.parentNode.insertBefore(wrap, t);
      wrap.appendChild(t);
    });
    return figures(box, slug, lang).then(function () { return box.innerHTML; });
  }

  /* ---------- rendering ---------- */

  function renderChrome(lang, slug) {
    var t = UI[lang];
    document.documentElement.lang = t.htmlLang;
    el.tocLabel.textContent = t.notes;
    el.tocToggle.textContent = t.notes;
    el.skip.textContent = t.skip;
    el.siteName.setAttribute('href', href('', lang));

    el.langLinks.forEach(function (a) {
      var l = a.getAttribute('data-lang');
      a.setAttribute('href', href(slug, l));
      if (l === lang) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current');
    });

    if (!posts.length) {
      el.list.innerHTML = '<li><span class="post-date" style="padding:.85rem var(--side-pad)">' + esc(t.empty) + '</span></li>';
      return;
    }
    el.list.innerHTML = posts.map(function (p) {
      var here = p.slug === slug ? ' aria-current="page"' : '';
      return '<li><a href="' + href(p.slug, lang) + '"' + here + '>' +
        '<span class="post-title">' + esc(title(p, lang)) + '</span>' +
        '<time class="post-date" datetime="' + esc(p.date) + '">' + esc(p.date) + '</time>' +
        '</a></li>';
    }).join('');
  }

  function renderStatus(text) {
    el.note.innerHTML = '<p class="status">' + esc(text) + '</p>';
  }

  function renderNote(post, lang, bodyHtml) {
    var t = UI[lang];
    var rows = [
      '<div><dt>' + esc(t.published) + '</dt><dd><time datetime="' + esc(post.date) + '">' +
        esc(formatDate(post.date, lang)) + '</time></dd></div>'
    ];
    (post.facts || []).forEach(function (f) {
      var text = esc(pick(f.text, lang));
      var value = f.href ? '<a href="' + esc(f.href) + '">' + text + '</a>' : text;
      if (f.note) value += esc(pick(f.note, lang));
      rows.push('<div><dt>' + esc(pick(f.label, lang)) + '</dt><dd>' + value + '</dd></div>');
    });
    el.note.innerHTML =
      '<header class="note-head"><h1>' + esc(title(post, lang)) + '</h1>' +
      '<dl class="facts">' + rows.join('') + '</dl></header>' +
      '<div class="prose">' + bodyHtml + '</div>';
  }

  function loadBody(post, lang) {
    var key = post.slug + '/' + lang;
    if (bodies[key]) return Promise.resolve(bodies[key]);
    return fetch('posts/' + encodeURIComponent(post.slug) + '/' + lang + '.md')
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (src) { return renderMarkdown(src, lang, post.slug); })
      .then(function (html) { return (bodies[key] = html); });
  }

  function show(userNavigated) {
    var route = parseRoute();
    var lang = route.lang;
    var t = UI[lang];
    var post = route.slug
      ? posts.filter(function (p) { return p.slug === route.slug; })[0]
      : posts[0];
    var slug = post ? post.slug : null;

    var sameNote = current.slug === slug;
    var doc = document.documentElement;
    var keepAt = sameNote && current.lang !== lang
      ? window.scrollY / Math.max(1, doc.scrollHeight - window.innerHeight)
      : null;

    renderChrome(lang, slug);
    closeToc();

    if (!post) {
      current = { slug: null, lang: lang };
      document.title = SITE_NAME;
      renderStatus(posts.length ? t.missing : t.empty);
      return;
    }

    document.title = title(post, lang) + ' | ' + SITE_NAME;
    if (el.description) el.description.setAttribute('content', pick(post.summary, lang) || SITE_NAME);

    var id = ++requestId;
    if (!bodies[slug + '/' + lang]) renderStatus(t.loading);

    loadBody(post, lang).then(function (html) {
      if (id !== requestId) return;
      renderNote(post, lang, html);
      current = { slug: slug, lang: lang };
      if (keepAt !== null) {
        window.scrollTo(0, keepAt * Math.max(0, doc.scrollHeight - window.innerHeight));
      } else if (userNavigated) {
        window.scrollTo(0, 0);
        el.main.focus({ preventScroll: true });
      }
    }).catch(function () {
      if (id !== requestId) return;
      current = { slug: null, lang: lang };
      renderStatus(t.failed);
    });
  }

  /* ---------- narrow-screen list ---------- */

  function closeToc() {
    el.toc.classList.remove('open');
    el.tocToggle.setAttribute('aria-expanded', 'false');
  }

  el.tocToggle.addEventListener('click', function () {
    var open = el.toc.classList.toggle('open');
    el.tocToggle.setAttribute('aria-expanded', String(open));
  });

  el.langLinks.forEach(function (a) {
    a.addEventListener('click', function () { writePref(a.getAttribute('data-lang')); });
  });

  /* ---------- start ---------- */

  window.addEventListener('hashchange', function () { show(true); });

  renderStatus(UI[parseRoute().lang].loading);
  fetch('posts/posts.json')
    .then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(function (data) {
      posts = (data.posts || []).slice().sort(function (a, b) {
        return a.date < b.date ? 1 : a.date > b.date ? -1 : 0;
      });
      show(false);
    })
    .catch(function () {
      var lang = parseRoute().lang;
      renderChrome(lang, null);
      renderStatus(UI[lang].failed);
    });
})();
