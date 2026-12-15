# jin-shikai.github.io

Source of <https://jin-shikai.github.io>. The site has no build step. `index.html` reads `posts/posts.json`, lists the notes on the left and renders the selected note's Markdown on the right. English is the default language and every note has a Chinese version.

[中文说明](#中文说明)

## Add a note

1. Create `posts/<slug>/en.md` and `posts/<slug>/zh.md`. Start each file with the first paragraph. The title comes from the manifest, so the files have no `#` heading.
2. Add an entry to `posts/posts.json`:

   ```json
   {
     "slug": "my-note",
     "date": "2027-01-31",
     "title":   { "en": "English title", "zh": "中文标题" },
     "summary": { "en": "One or two sentences.", "zh": "一两句话。" },
     "facts": [
       { "label": { "en": "Pull request", "zh": "PR" }, "text": "owner/repo #123", "href": "https://github.com/owner/repo/pull/123" }
     ]
   }
   ```

   `facts` is optional. Each row appears under the title. `href` turns the text into a link, and `note` adds plain text after it. `label`, `text` and `note` take either a string or an `{ "en", "zh" }` pair.
3. Commit and push to `main`. GitHub Pages publishes the root of the branch.

The list is sorted by `date`, newest first.

## Links

| Address | Shows |
| --- | --- |
| `/#/my-note` | the note in English |
| `/#/zh/my-note` | the note in Chinese |
| `/` | the newest note, in English unless the reader chose Chinese before |

## Code blocks

highlight.js colours fenced blocks. The bundle covers the common languages, plus `llvm` and a small `mlir` grammar defined in `assets/js/app.js`. Use `text` for a block with no highlighting.

## Figures

Put image files next to the note and reference them by file name: `![alt text](figure.svg "Caption")`. The title in quotes becomes the caption. The page inlines local SVG files, so they can use the page's CSS variables (`--ink`, `--accent`, and so on) and follow dark mode. Inside an SVG, mark text with the classes `fg-en` and `fg-zh` to show one language at a time.

## Preview locally

```sh
python3 -m http.server 8000
```

Then open <http://localhost:8000>. Opening `index.html` from disk does not work, because the page loads the notes with `fetch`.

## Third-party files

| Files | Project | Licence |
| --- | --- | --- |
| `assets/vendor/marked.umd.js` | [marked](https://github.com/markedjs/marked) 18.4.2 | MIT |
| `assets/vendor/highlight.min.js`, `hljs-llvm.min.js` | [highlight.js](https://github.com/highlightjs/highlight.js) 11.13.0 | BSD 3-Clause |
| `assets/fonts/*.woff2` | [IBM Plex](https://github.com/IBM/plex) Sans and Mono | SIL OFL 1.1 |

---

## 中文说明

这是 <https://jin-shikai.github.io> 的源码。站点没有构建步骤。`index.html` 读取 `posts/posts.json`，左侧列出文章标题，右侧渲染所选文章的 Markdown。默认语言是英文，每篇文章都有中文版。

### 新增文章

1. 新建 `posts/<slug>/en.md` 和 `posts/<slug>/zh.md`。文件直接从第一段正文写起。标题取自清单文件，所以正文里不写 `#` 一级标题。
2. 在 `posts/posts.json` 里加一项，字段见上面的英文示例。`facts` 可以省略，它的每一行显示在标题下方。`href` 让文字变成链接，`note` 在链接后面追加一段纯文本。`label`、`text`、`note` 可以是字符串，也可以是 `{ "en", "zh" }`。
3. 提交并推送到 `main`。GitHub Pages 发布分支根目录。

目录按 `date` 从新到旧排序。

### 链接

`/#/my-note` 是英文版，`/#/zh/my-note` 是中文版。访问 `/` 显示最新一篇，默认英文，读者之前选过中文则显示中文。

### 代码块

代码块由 highlight.js 着色，支持常见语言，另外加了 `llvm` 和一个定义在 `assets/js/app.js` 里的 `mlir` 语法。不需要着色的代码块用 `text`。

### 插图

图片文件放在文章同一个目录下，用文件名引用：`![替代文字](figure.svg "图注")`。引号里的标题会显示成图注。页面会把本地 SVG 内联进来，所以 SVG 可以使用页面的 CSS 变量（`--ink`、`--accent` 等），并跟随深色模式。SVG 里的文字加上 `fg-en` 或 `fg-zh` 类，就只在对应语言下显示。

### 本地预览

```sh
python3 -m http.server 8000
```

然后打开 <http://localhost:8000>。直接从磁盘打开 `index.html` 不行，因为页面用 `fetch` 加载文章。
