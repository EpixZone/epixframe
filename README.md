# EpixFrame

Unified communication library for EpixNet sites. Provides the iframe-to-wrapper postMessage bridge, 60+ convenience methods for every EpixNet API command, and a minimal event system.

Zero runtime dependencies. See [unreleased changes](CHANGELOG.md).

## Installation

Xites must work offline and over Tor, so they vendor their libraries instead
of loading them from a CDN. Download a build from this repository's `dist/`
folder (pick the release tag you want) and commit it into your xite:

| File | Use |
|------|-----|
| `dist/epixframe.min.js` | Script tag (minified UMD). Recommended. |
| `dist/epixframe.js` | Script tag (readable UMD). |
| `dist/epixframe.esm.js` | ES module (`<script type="module">` or a bundler). |
| `dist/epix-files.js` | Optional [file previews](#file-previews) with `window.EpixFiles`. |
| `dist/epix-files.esm.js` | Optional file previews with the named export `create`. |

For example, save `dist/epixframe.min.js` as `js/lib/epixframe.min.js` in
your xite and sign it with the rest of the xite's files.

The package is not published on npm yet (publication as `@epixzone/epixframe`
is planned); until then, vendor the file as above.

### Script tag

```html
<script src="js/lib/epixframe.min.js"></script>
```

This creates:
- `window.EpixFrame`  - the constructor (for subclassing)
- `window.epixFrame`  - the shared instance, created on first use

### ES module

```javascript
import { EpixFrame, epixFrame } from './js/lib/epixframe.esm.js';

const info = await epixFrame.siteInfo();
```

`epixFrame` is the shared instance (the same object as `window.epixFrame` in
the script-tag build), created lazily on first use. For code written against
1.0.x, calling it as a function (`epixFrame()`) still returns that instance.

### CoffeeScript

```html
<script src="js/lib/epixframe.min.js"></script>
```

```coffeescript
class EpixTalk extends EpixFrame
  onOpenWebsocket: ->
    @cmd "serverInfo", {}, (ret) =>
      @server_info = ret
```

## Quick start

### Simple site

```html
<script src="epixframe.min.js"></script>
<script>
  epixFrame.on('openWebsocket', async function () {
    var info = await epixFrame.siteInfo();
    document.title = info.content.title;
  });
</script>
```

### Subclass pattern (CoffeeScript)

```coffeescript
class MyApp extends EpixFrame
  init: ->
    # Called at construction time

  onOpenWebsocket: ->
    @cmd "siteInfo", {}, (site) =>
      @site_info = site
      @loadContent()

  onRequest: (cmd, message) ->
    if cmd == "setSiteInfo"
      @site_info = message.params
      @updateUI()
    else
      @log "Unknown", cmd
```

Overriding a hook does not silence the matching event: `openWebsocket`,
`closeWebsocket` and `request` are emitted after the hook runs, whether or not
the override calls `super`.

### TypeScript / React

```typescript
import { epixFrame } from './js/lib/epixframe.esm.js';

async function loadPosts() {
  const rows = await epixFrame.dbQuery(
    'SELECT * FROM topic ORDER BY added_at DESC LIMIT ?', { limit: 20 }
  );
  return rows;
}
```

## API Reference

### Core

| Method | Returns | Description |
|--------|---------|-------------|
| `cmd(name, params?, cb?)` | `Promise<any>` or `void` | Send command to wrapper. Returns Promise when no callback provided. |
| `response(to, result)` | `void` | Respond to a wrapper request by message ID. |
| `log(...args)` | `void` | Console log with `[EpixFrame]` prefix. |

### Lifecycle hooks

Override these in your subclass (calling `super` is optional; the matching
event is emitted either way):

| Method | Description |
|--------|-------------|
| `init()` | Called at the end of the constructor. |
| `onOpenWebsocket()` | Called when wrapper websocket opens, then `openWebsocket` is emitted. |
| `onCloseWebsocket()` | Called when wrapper websocket closes, then `closeWebsocket` is emitted. |
| `onRequest(cmd, message)` | Called for unhandled wrapper commands (`setSiteInfo`, etc.), then `request` is emitted. |

### Events

```javascript
epixFrame.on('openWebsocket', function () { /* ... */ });
epixFrame.once('openWebsocket', fn);
epixFrame.off('openWebsocket', fn);
epixFrame.off('openWebsocket'); // remove all
```

Events: `openWebsocket`, `closeWebsocket`, `request`.

### Wrapper

| Method | Description |
|--------|-------------|
| `serverInfo()` | Server configuration and version. |
| `siteInfo()` | Current site info (address, peers, settings). |
| `getLocalStorage()` | Read site-scoped local storage (data written by 1.0.x, wrapped in a one-element array, is unwrapped). |
| `setLocalStorage(data)` | Write site-scoped local storage; `data` is stored as given. |
| `getState()` | Get current wrapper history state. |
| `pushState(state)` | Push history state. Fire-and-forget. |
| `replaceState(state)` | Replace history state. Fire-and-forget. |
| `setViewport(viewport)` | Set viewport meta tag. Fire-and-forget. |
| `setTitle(title)` | Set page title. Fire-and-forget. |
| `notify(type, message, timeout?)` | Show notification (`'info'`, `'done'`, `'error'`). Fire-and-forget. |
| `confirm(message)` | Show confirmation dialog. Resolves `true` on click; dismissing it sends no answer (stays pending). |
| `prompt(message, type?, caption?, placeholder?)` | Show prompt dialog. `type` defaults to `'text'`, `caption` (button label) to `'OK'`. Resolves with the text. |
| `openWindow(url)` | Open URL in new window. Fire-and-forget. |
| `innerLoaded()` | Signal that inner frame has loaded. Fire-and-forget. |
| `requestPermission(perm)` | Request a permission (e.g. `'ADMIN'`, `'Merger:EpixPost'`). If already granted the wrapper sends no answer, so check `siteInfo().settings.permissions` first. |

Fire-and-forget methods: the wrapper never answers these commands, so they
register no callback and return a Promise that is already resolved once the
message is posted.

### Portable Xite links

Use `EpixFrame.links` without creating a frame. Its helpers work offline.
They do not install a global paste handler, fetch content or grant access.

```js
const links = EpixFrame.links;
const shared = 'epix://' + galleryAddress + '/images/';
const accepts = ref => ref.startsWith(shared) && /^[a-z0-9-]+[.]png$/.test(ref.slice(shared.length));
const remove = links.installPaste(document, accepts, 'textarea.comment');

// Normalize typed or restored text before signing the body.
const body = links.portableText(editor.value, accepts);
remove(); // Stop listening when the composer closes.
```

- `validAddress(address)` checks the canonical 43 or 63 character Xite address and checksum.
- `toEpix(href)` converts an HTTP(S) loopback gateway, isolated localhost
  or Epix proxy URL into `epix://address/path`. It returns `null` for
  unsupported hosts, credentials, invalid addresses or unsafe paths.
  Paths accept plain URL segments and simple query parameters. Use a
  strict allowlist for shareable paths and parameters in your Xite.
- On a connected frame, use `frame.localUrl(reference)` to get the reader's
  URL even when the content iframe runs on an isolated hostname.
- `toLocal(reference, wrapperOrigin)` builds the URL for the reader's
  gateway or proxy. Supply the trusted wrapper origin, including its port.
  Validate the reference and obtain any required permission before loading.
- `portableText(text, accepts, start?, end?)` converts complete accepted
  links in the specified range, skipping Markdown code samples. Offsets
  refer to the original text. The end is exclusive.
- `portablePaste(value, start, end, pasted, accepts)` returns just the
  replacement string for editors that manage their own selections and undo.
- `installPaste(editor, accepts)` handles plain text in a textarea or
  contenteditable. Pass a third argument to delegate to matching editors
  under a root. The returned function removes the listener.

### Attachments from Lockr

Load EpixFrame, EpixFiles and the [preview styles](#file-previews).
Use the main Lockr manager's address from your signed Xite configuration.
Never take the picker address from a post, link or pasted text.

```js
const files = EpixFiles.create({frame: epixFrame});
const stop = files.installAttachments(document, 'textarea.comment', {
  address: 'epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a'
});

function sendDraft(form) {
  if (files.attachmentsPending(form)) return;
  // Send the draft with its portable links, then end the session.
  files.cancelAttachments(form);
}

// Call stop() when unmounting the editor.
```

**Attach from Lockr** opens the manager in a separate window. Select
existing files or paste and drop files into the draft. Lockr shows the
requesting Xite, owner, folder and access before publishing new files.
Encrypted folders keep their inherited access rules. Sending a link
doesn't grant the recipient access. Choose sensitive files in Lockr if
the composing Xite should never see the original bytes.

With a linked xID you can allow automatic uploads to that folder for
the rest of the draft. Only allow an editor you trust. It can submit
more files while the approval is active. Close the picker or choose
**Stop automatic uploads** to end it. Each batch handles up to 100
nonempty files. The editor inserts only `epix://<address>/?file=<id>`
links at the caret. Ordinary text paste and `installPaste` still work.

Use `installAttachments(editor, null, options)` for a single textarea or
contenteditable element. For CodeMirror 5, supply `getCodeMirror(editor)`
if the editor isn't discovered automatically. Provide `mount(editor, bar)`
to place controls outside the default location. The manager address
defaults to the configured `pdfViewer.address` when omitted. Native form
submission waits for pending attachments. Check `attachmentsPending` for
custom send actions, and call `cancelAttachments` when reusing a form for
another draft. Dismissing a draft leaves already signed files in Lockr.

Other picker Xites can define their own protocol. Call
`epixFrame.openPicker(address)` synchronously inside a user gesture.
The updated local EpixNet wrapper opens the chosen provider with
`?pick=1` and returns a MessagePort. Use an isolated loopback origin or
the HTTPS desktop proxy. Wait for the provider's ready message before
sending files. Handle `unavailable` (including blocked pop-ups) and
`cancel`, and send `{type: "done"}` before closing a completed port.
The wrapper grants no file, signing or merger privileges.

### File previews

Any Xite can use EpixFiles to convert pasted local URLs to portable links
and show preview cards. Load `epix-files.js` after EpixFrame and include
`extras/epix-files.css`. Copy `extras/lockr-worker.js` beside the HTML page
so the browser can stream media on an isolated, secure Xite origin.
Sign these files with your Xite. For TypeScript, copy the matching
files from `types/` alongside the JavaScript files.

```js
const files = EpixFiles.create({frame: epixFrame, links: EpixFrame.links});
const stopPaste = files.installPaste(document, 'textarea.comment');
const body = files.portableText(editor.value); // Save this text.
files.mount(article); // After rendering the saved text safely.

// When removing the article or editor
files.closeIn(article);
stopPaste();
```

Use `files.acceptsLink(href)` when filtering links for the renderer. It
also recognizes password shares that only open in Lockr. Use
`files.accepts(href)` to check whether the inline reader knows the route.

Use `files.reference(address, 'gallery/photo.png', sha512)` with the
64 lowercase hex characters from the signed file declaration. Unsupported
references return `null`. Clicking **Show** can request read
permission for the **source Xite**. The grant covers the Xite.

Visible cards reopen automatically while the grant and the complete local
file are available. PDFs also need the installed viewer. These checks
never prompt or fetch missing files from peers. Audio and video wait for
playback. Use `files.mount(article, {manualPictures: true})` for Data saver
to keep all previews manual, including approved inline images.

Choose **Show** for images, audio, video and PDFs. **Download** saves a ZIP
through the browser. For a Lockr ID, a filename in the Markdown link title
can suggest an icon before access is granted. The signed catalog determines
the file type. Opening the page never saves an archive.

Choose **…** then **Show thumbnail** to request a small JPEG for a public
Lockr image or video. This can prompt for access. It fetches only the
signed metadata and separate thumbnail. **Show** still works if there
is no thumbnail. The video player reuses a requested thumbnail as its
poster while the signed digest matches. Encrypted files stay in Lockr.

Choose **…** then **Open source lockr** to open that file in the owner's
Lockr. A personal Lockr is an independent clone of the template. Only the
owner sees file management controls. For ordinary signed paths and user
slots, **Open source Xite** opens the publishing Xite.

**×** closes the preview. For optional downloads, EpixNet asks before
removing the local copy. Dismiss the prompt to keep it. Leaving the page
keeps your downloads.

For example, `[Orbit image](epix://<address>/?file=<id> "orbit.png")`
keeps **Orbit image** as the caption. The menu link uses the reader's
local port, the publishing Lockr address and the original file ID.

EpixFiles sends `fileRemoveLocal` only for an explicit close. It passes the
signed paths and hashes for the previewed file or its Lockr chunks. EpixNet
protects pinned downloads, required files, local edits and your own uploads.
An older node can still close the preview without removing the file.

Select the signal bars on an audio or video player to see the chunk map,
playback buffer, transfer rates, request counts and peer activity.
**Copy stats** leaves out file paths, peer addresses and raw errors. For a
named public Lockr file each peer can show the share of the file it
reported, a strip of available ranges and the age of that report. Unknown
coverage is shown separately. Older Lockr files use separate objects.
Their per-peer percentages apply only to the active chunk. For a signed
asset the player uses the node's chunk map.

Use `await files.openLocal(href, signal)` for the same local checks in a
custom renderer. Missing grants or files reject the call. Lockr readers
check chunk presence up front and verify each range as it is read.

For a custom thumbnail button, call `await files.thumbnail(href, signal)`
on click. It returns `{blob, sha512}` and rejects missing or invalid previews.
Revoke any object URL you create when the image is removed. The reader
checks the catalog's thumbnail ID, the signed optional page, size and
digest, and accepts only JPEGs up to 48 KiB and 480 × 480 pixels without
APP or comment metadata.

- Named public Lockr files and public objects use pinned, verified ranges.
  Their sizes and offsets must be positive, exact JavaScript integers
  (offsets may start at zero). The older numbered-chunk format remains
  readable. Protected files offer **Open in Lockr**. Password links
  retain the wrapped key and open directly in the source Lockr without
  an inline read. Share the password separately.
- A signed optional Xite asset can also stream by range. Give it a
  `files_optional` declaration with a signed `sha512`, byte count and
  `b3` object ID for remote range reads. Use `files.reference` to share it.
- Required root assets and small legacy assets buffer up to 16 MiB.
  Public user slots keep their separate 256 KiB limit. An isolated service
  worker is required for media playback above the 16 MiB fallback budget.
- Images, audio and video use browser codecs. HTML and SVG have no inline preview.
  For PDFs, configure the [shared viewer](#shared-viewer) below.
- To build your own player, call `await files.open(href, signal)` from a
  user action. The reader exposes `name`, `type`, `size` and an async
  `read(start, end)` with an exclusive end. Request up to 1 MiB per range.

#### Video catalog links

Any Xite can publish `epix://address/?Watch/movie-id` links using the
DeFlix convention. The card resolves the ID from required, signed
`data/catalog/<category>.json` files after a read grant. Each catalog
contains a `video` array. IDs and category names allow up to 128 letters,
digits, underscores or hyphens. The viewer verifies up to 64 catalog
pages totaling 8 MiB and requires one matching ID.

```json
{
  "video": [{
    "video_id": "movie-id",
    "title": "Sunset",
    "sources": [
      {"src": "video/sunset.mp4", "type": "video/mp4"},
      {"src": "video/sunset-low.webm", "type": "video/webm", "label": "480p"}
    ],
    "captions": [{"src": "captions/sunset.en.vtt", "lang": "en", "label": "English"}]
  }]
}
```

The first source must name a supported relative video path in the root's
signed `files_optional`. Browser playback uses the signed revision for
that session. Reopening a Watch link follows catalog updates. Use a
digest-pinned asset URL for a fixed revision. The embedding Xite never
loads scripts from the video publisher.

#### Subtitles and video quality

The first source plays as **Original**. The publisher can provide up to
eight alternate encodes of the same timeline and eight WebVTT tracks.
Choose **Video quality** to change versions at the current time, keeping
the playback speed and play or pause state. If an alternate fails, the
player keeps or restores the original. Choose **Subtitles** to load a
language or **Off** to remove it. Controls appear only for valid choices.
The player never transcodes video.

For Watch links, put every track in the same root's signed
`files_optional`. Give each video a `b3` pin for remote streaming.
Keep paths relative to the Xite. Use distinct labels up to 40 characters
and a subtitle language code such as `en` or `fr-CA`. Use UTF-8 `.vtt`
files up to 1 MiB with timed cues and no stylesheet blocks. EpixFiles
checks the complete subtitle against its signed digest before handing it
to the browser as a local text track.

Public Lockr videos can instead declare `playback.captions` and
`playback.sources` in the signed folder. Reference another public file
in that folder by its `id` and `sha512`, with a `label` and, for
subtitles, `lang`. Include only alternatives in `playback.sources`.
Encrypted files and stale references are excluded.

The file reader exposes these choices as `reader.playback`. Call
`captions[i].read(signal)` for verified WebVTT bytes or
`sources[i].open(signal)` for another range reader. No extra file loads
before selection. A custom `openLocal` reader stays local even when
switching. The embedded card allows an explicit selection to request
the selected file under the existing grant.

A Xite with its own verified range reader can load `dist/epix-playback.js`
and `extras/epix-files.css`. Create an `EpixPlayback.MediaTransfer` for the
current file and pass it to `EpixPlayback.mountPlayback(container, type, transfer)`.
It returns the audio or video element with the Epix controls and transfer
panel attached. Report requested ranges with `begin` and completed reads
with `served`. Call `verified` only for fully verified objects.
Use `EpixPlayback.switchTransfer(player, file.transfer)` in `onSource`
to follow quality changes. An omitted transfer restores the original.

After setting the player's local `src`, call `EpixPlayback.attach` with the
[playback options](types/epix-playback.d.ts). Supply local worker or
object URLs from a verified reader. Pass asynchronous original read
failures to the returned `fail` callback. Abort the session when closing
to release tracks, temporary URLs and alternate readers.

**Transfer details** shows peer coverage for the sampled range of the
selected version. The player treats reports aged 90 seconds or more as
unknown. A partial cell cannot confirm a gap. When playback stalls, check
the message for missing ranges, connectivity, unsupported codecs or a
denied grant. An availability report never grants access or downloads
a file.

#### Saving files

The ZIP action streams large files through a one-use attachment URL in
the isolated worker. Keep the tab open until the browser receives the
last byte. The worker requests one range at a time. Closing the card
or cancelling the browser download stops the transfer.

To reuse this on a custom file page, include `dist/epix-save.js` and
the matching `extras/lockr-worker.js`. From a user action call
`await EpixSave.saveFile({reader, name, controlPage, progress})`.
The reader must supply a positive byte size, an abort signal and
`read(start, end)` returning an exact Uint8Array. The async
`controlPage()` callback must check the isolated origin, register the
signed worker beside the page and wait for that worker to control
the tab. Keep secrets in the page. Only the displayed filename,
size and requested data are sent to the worker. The optional
`progress(done, total)` callback receives byte counts. Small saves
up to 16 MiB can use a Blob. Larger top-level direct user actions may
use the browser's file picker when available.

### Xite prerequisites

Declare up to eight distinct direct dependencies in signed `content.json`.
For example, a Xite that only needs Epix Lockr for PDF previews can add
this optional entry.

```json
{
  "prerequisites": [{
    "address": "epix18ketw9pqv0lyu9qfclfqf3qmsvge8d9655a8lkhzqxckc0hjvd2qfnkx2a",
    "title": "Epix Lockr",
    "required": false
  }]
}
```

For a dependency needed at startup, set `required` to `true` and
explicitly wait before starting your app.

```js
epixFrame.once('openWebsocket', async () => {
  try {
    await epixFrame.ensurePrerequisites();
  } catch (error) {
    showRetry(error);
    return;
  }
  startApp();
});
```

The helper checks required entries in order, one level deep. For an
optional feature use `await epixFrame.ensurePrerequisite(address, signal)`
when requested. The local wrapper asks before adding a missing Xite,
which may then seed files to peers. It displays peer discovery and
download progress. Declining rejects the wait. Polling stops after about
two minutes or when the signal aborts. Stopping the wait leaves the
node's download alone.

For custom UI, `await epixFrame.xitePrerequisite(address)` checks status
without asking to install. Pass `true` as the second argument to request
installation. The result includes `status` (`missing`, `declined`,
`downloading` or `ready`) and any available `clone_status` counters.

### Shared viewer

A provider can export installed scripts and styles by listing paths in
`shared_assets` in its signed root manifest. Each must be a regular
`files` entry of up to 2 MiB, for example `vendor/viewer.js` or
`css/viewer.css`. Use the provider's signed `files[path].sha512` as the
pin in `epix://address/path?sha512=pin`.

- `await epixFrame.sharedAssetGet(url)` returns verified bytes as a
  `Uint8Array`. It requires a locally installed provider and grants no
  access to other files.
- `await epixFrame.loadSharedScript(url, signal)` loads a pinned script
  once per frame. **It runs with your Xite's permissions.** Review the
  script and keep the address and pins in your signed code. Never take
  these values from posts or other user input.

For PDF previews, use the optional prerequisite above and pass
`pdfViewer: {address, pins}` to `EpixFiles.create`. Copy `address` from the
[reviewed Lockr starter](https://github.com/EpixZone/EpixLockr-Xite/blob/3d73aba10d6df2527fcb6f74e19415023ac2f9f8/scripts/starter/content.json)
and map `pdf-viewer.js`, `vendor/pdf.js` and `vendor/pdf-worker.js` to
their respective pins in `pins`. EpixFiles checks the installed viewer
when a PDF opens. Download consent and access to the document are
separate decisions.

### Public user files

`EpixFrame.links.parsePublicFile(url)` recognizes
`epix://address/data/users/name.epix/filename?sha512=pin`. The store's
signed `public_file` policy specifies the filename and authorized writer.

| Method | Description |
|--------|-------------|
| `corsPermission(address)` | Request read access to another Xite. The default xID profile photo slot already allows reads. |
| `publicFileGet(url)` | Read a verified file as base64. Pass `{prepare_only: true}` as a second argument to prepare the file and return `true`. |
| `publicFilePublish({address, directory, filename, content_base64})` | Ask to sign and publish 1 byte to 256 KiB for the selected xID. Returns `{url, published, peers}`. Check `published` before sharing. |

### Files

| Method | Description |
|--------|-------------|
| `fileGet(path, opts?)` | Read file contents. `opts`: `{ required, format, timeout }` |
| `fileWrite(path, content)` | Write file (base64 string). |
| `fileUpload(params)` | Begin, resume, check, finish or cancel an owner upload. |
| `fileReadRange({inner_path, offset, length, sha512, local_only?, mirror?})` | Read up to 1 MiB of a signed optional file as base64. A local-only cache miss returns null. |
| `fileDelete(path)` | Delete a file. |
| `fileList(path)` | List files in directory. |
| `fileRules(path)` | Get signing rules for a path. |
| `fileNeed(path, opts?)` | Request file from network. |
| `dirList(path, opts?)` | List a directory's entries (names). With `{ stats: true }`: `[{ name, is_dir, size }]`. |

#### Resumable owner uploads

Use a new random `upload_id` of 32 lowercase hex characters for each
file. Persist the ID with the selected destination until the upload
finishes. Every call includes that ID and the same `inner_path` in the
owned Xite. Use a passive file matching its signed optional policy, for
example `video/film.mp4` or `data/public/films/film.mp4`. Under `data/`
only `data/public/` is eligible. Encrypted writers send only
ciphertext and count stored bytes, including encryption overhead.

| Action | Additional parameters | Result |
|---|---|---|
| `begin` | `size`, optional `metadata` string up to 512 KiB | Original size, acknowledged byte offset, saved metadata and any completion digest |
| `read` | `offset`, `length` up to 2 MiB | Staged `content_base64` |
| `append` | Current `offset`, `content_base64` up to 2 MiB decoded | Updated byte offset |
| `finish` | `sha512` as the first 64 hex digits of the stored file's SHA-512 | Verified digest, size and offset |
| `cancel` | None | `ok` after clearing the private checkpoint |

After reconnecting call `begin` again. Validate that the selected input
still matches the uploaded prefix before resuming. Rebuild the digest
incrementally and check each append acknowledgement. Keep any private
metadata sealed. Never put keys or passwords in the checkpoint. A
successful finish installs the file. Sign and publish the containing
manifest separately. Cancel the checkpoint when the upload is no longer
needed. A lost acknowledgement can be recovered with the same ID.

### Database

| Method | Description |
|--------|-------------|
| `dbQuery(query, params?)` | Execute SQL query on site's merged database. |
| `watchDbQuery(query, params?, onRows, options?)` | Read the local database now and subscribe to changes. Returns a handle with `refresh()` and `unsubscribe()`. |

#### Keep an open view up to date

```js
function openFeed(frame, list) {
  const watch = frame.watchDbQuery(
    'SELECT title FROM post ORDER BY date_added DESC LIMIT :count',
    { count: 20 },
    rows => {
      const items = rows.map(row => {
        const item = document.createElement('li');
        item.textContent = row.title;
        return item;
      });
      list.replaceChildren(...items);
    },
    { onError: error => console.warn('Could not update feed', error) }
  );

  // Call this cleanup function when leaving the feed or changing filters.
  return () => watch.unsubscribe();
}
```

Use the same frame instance that handles the page's wrapper messages. In a
subclass, call `this.watchDbQuery(...)`. Pass a SQL string or a function returning
one to recalculate time windows on each read. Keep user input in the bindings.
A query without bindings can use `frame.watchDbQuery(sql, onRows)`.

The wrapper already forwards changes for this Xite and its permitted merged
sites. A JSON `file_done`, `file_deleted`, `site_done` or `updated` event asks
the watch to re-run the ordinary local `dbQuery`. Successful JSON writes,
deletes, signing, publishing, database reloads, rebuilds and merged-site
removals by the same frame also trigger a read. The node can suppress the
writer's own file event. A quiet page does no polling. This works with the
existing node API and does not parse SQL to infer dependencies.

One query runs at a time per watch. If more changes arrive during a read,
the watch schedules one follow-up. It pauses new reads while the page is
hidden or disconnected, catches up on return and delivers a fresh snapshot
after the socket reopens. Calling `refresh()` requests a result even when the
rows are unchanged. Calling `unsubscribe()` twice is safe.

The callback receives `(rows, isCurrent)`. Return a Promise when another read
must finish before the next result. After awaiting it, check `isCurrent()`
before updating the page. It becomes false on a newer delivery, disconnect,
timeout or unsubscribe. A failed read never substitutes an empty list.

| Option | Default | Effect |
|---|---|---|
| `matches(info)` | All relevant events | Filter wrapper notifications, for example `info => info.address === selectedHub`. Local writes, manual reads and lifecycle checks bypass this filter. |
| `distinct` | `true` | Skip identical ordered rows. Set to `false` if comments or vote counts can change independently of the primary rows. |
| `interval` | `300` | Minimum milliseconds between automatic reads. |
| `retries` | `2` | Extra attempts after a database error or query timeout. |
| `retryDelay(attempt)` | `attempt => 500 * attempt` | Delay in milliseconds, starting with attempt 1. |
| `timeout` | `60000` | Maximum milliseconds for a query and separately for an async callback. Use 0 to disable. |
| `onError(error)` | Log to console | Handle a failed callback or exhausted retries. The subscription stays active. |

### Site management

| Method | Description |
|--------|-------------|
| `siteSign(privatekey?, innerPath?, opts?)` | Sign site content. |
| `sitePublish(privatekey?, innerPath?, opts?)` | Sign and publish. |

### Identity (xID)

| Method | Description |
|--------|-------------|
| `certSelect()` | Open the xID certificate selector. |
| `xidResolve(address)` | Resolve address to xID name. |
| `xidResolveName(name)` | Resolve xID name to address. |
| `xidResolveBatch(addresses)` | Batch resolve addresses. |
| `xidResolveIdentity(address)` | Full identity lookup. |
| `xidResolveSite(site)` | **Deprecated**: the node has no such command, so this logs a warning and rejects. Use `siteInfo().canonical_domain` for the current xite, or `xidResolveName(name)`. |

### Encryption / Signing

| Method | Description |
|--------|-------------|
| `encrypt(text, publickey?)` | ECIES encrypt. |
| `decrypt(text)` | ECIES decrypt with user's key. |
| `sign(text)` | ECDSA sign. |
| `verify(text, address, signature)` | ECDSA verify. |
| `getPublicKey(index?)` | Get user's public key. |
| `pubToAddr(pubkey)` | Convert public key to address. |

### Feed / Newsfeed

| Method | Description |
|--------|-------------|
| `feedFollow(feeds)` | Set followed feeds. |
| `feedList()` | List followed feeds. |
| `feedQuery(params?)` | Query feed items. **Requires ADMIN.** |
| `feedSearch(query)` | Search feeds. **Requires ADMIN.** |

### Content filtering

| Method | Description |
|--------|-------------|
| `muteAdd(authAddr, certUserId, reason)` | Mute a user. |
| `muteRemove(authAddr)` | Unmute a user. |
| `muteList()` | List muted users. **Requires ADMIN.** |

### Optional files

| Method | Description |
|--------|-------------|
| `optionalFilePin(path)` | Pin an optional file. |
| `optionalFileUnpin(path)` | Unpin an optional file. |
| `optionalFileDelete(path)` | Delete an optional file. |
| `optionalFileInfo(path)` | Get optional file info. |
| `optionalFileList(filterInnerPath?, opts?)` | List optional files. `filterInnerPath` is a SQL LIKE pattern (`'data/videos/%'`). `opts`: `{ address, filter, orderby, limit }` (`filter` defaults to `'downloaded'`). An options object may be the only argument. |
| `optionalHelp(dir, title, addr?)` | Help distribute optional files. |
| `optionalHelpRemove(dir, addr?)` | Stop helping distribute. |

### Merger sites

| Method | Description |
|--------|-------------|
| `mergerSiteAdd(addresses)` | Add merger sub-site(s). |
| `mergerSiteDelete(address)` | Remove merger sub-site. |
| `mergerSiteList(querySiteInfo?)` | List merger sub-sites. |

### VRF beacon

| Method | Description |
|--------|-------------|
| `vrfGetBeacon(height)` | Beacon at a block height: `{ height, beacon, proposer, timestamp }`. |
| `vrfLatestBeacon()` | Most recent beacon, same shape. |
| `vrfDeriveRandom(beacon, seed, count)` | `count` hex values from a beacon's hex `beacon` string: `value[i] = sha256(beacon + seed + i)`. Resolves with a plain array. |
| `vrfMultiBlockBeacon(endHeight, blocks)` | Beacon combined over `blocks` blocks (1 to 256) ending at `endHeight`: `{ beacon }`. |
| `vrfInvalidateCache()` | No-op on the current node (it keeps no beacon cache); resolves `'ok'`. |

```javascript
const b = await epixFrame.vrfLatestBeacon();
const [roll] = await epixFrame.vrfDeriveRandom(b.beacon, 'dice-42', 1);
```

### Chain RPC URLs

| Method | Description |
|--------|-------------|
| `chainRpcUrl()` | Get the Cosmos REST API URL from EpixNet config. |
| `chainEvmRpcUrl()` | Get the EVM JSON-RPC URL from EpixNet config. |
| `chainBlockExplorerUrl()` | Get the block explorer URL from EpixNet config. |

These methods fetch from `serverInfo` and cache the result. Use them instead of hardcoding RPC URLs.

### Ajax

| Method | Description |
|--------|-------------|
| `monkeyPatchAjax()` | Patch `XMLHttpRequest` and `fetch` to add the xite's ajax key to requests for the node's own host (relative URLs and URLs whose host is `location.host`). Other hosts never get the key. Same-host requests made before the key arrives wait for it. Resolves once the key is known; safe to call more than once. |

In a sandboxed xite frame, reading the xite's own files with `fetch` or `XHR`
needs the ajax key, so call `monkeyPatchAjax()` once at startup.

## Dual API: Promises and callbacks

Every command supports both styles:

```javascript
// Promise
var info = await epixFrame.siteInfo();

// Callback
epixFrame.cmd('siteInfo', {}, function (info) {
  console.log(info);
});
```

In **Promise mode**, if the result contains an `error` property, the Promise rejects. In **callback mode**, the result is passed as-is (backward compatible with CoffeeScript sites that check errors themselves).

## CoffeeScript migration guide

If your site currently uses `Class.coffee` + `EpixFrame.coffee`:

1. **Remove** `Class.coffee` and `EpixFrame.coffee` from your build
2. **Add** the EpixFrame script tag before your app script:
   ```html
   <script src="js/epixframe.min.js"></script>
   ```
3. **Change** your app class to extend `EpixFrame`:
   ```coffeescript
   # Before
   class EpixTalk extends Class

   # After
   class EpixTalk extends EpixFrame
   ```
4. **Replace** `@cmd "wrapperXxx"` calls with convenience methods where desired (optional  - raw `cmd()` still works):
   ```coffeescript
   # Before
   @cmd "wrapperNotification", ["info", "Hello"]
   # After (optional)
   @notify "info", "Hello"
   ```

The `cmd()` method signature is fully backward compatible. `@log()` still works. `waiting_cb`, `wrapper_nonce`, and `next_message_id` are still accessible as instance properties.

## Properties

| Property | Type | Description |
|----------|------|-------------|
| `isEmbedded` | `boolean` | `true` if running inside EpixNet wrapper. |
| `url` | `string\|null` | URL passed to constructor. |
| `waiting_cb` | `object` | Pending callback map (CoffeeScript compat). Fire-and-forget methods add nothing to it. |
| `wrapper_nonce` | `string\|null` | Wrapper authentication nonce. |
| `next_message_id` | `number` | Next message ID counter. |

## Building from source

```bash
npm install
npm run dist    # dist/epixframe.js, dist/epixframe.min.js, dist/epixframe.esm.js
npm test        # node --test against the built dist/ files
```

Commit the rebuilt `dist/` files with every source change: xites vendor them
directly. Pull requests rebuild and compare the distributions, then run
the tests against both the readable and minified builds. To test the
minified build locally, run `EPIXFRAME_BUILD=epixframe.min.js npm test`.

To exercise the media controls with synthetic silent videos in Chromium,
run `EPIX_BROWSER_TEST_TOOLS=/path/to/node_modules node tests/playback.browser.cjs`
with Playwright and Chromium installed. This checks both service worker
streaming and the small-file fallback.

[SonarQube Cloud](https://sonarcloud.io/dashboard?id=EpixZone_epixframe)
automatically analyzes changes to `src/` and `tests/` on pull requests
and pushes to `main`. The generated distributions are checked by the
build job. Consumers that vendor them may also analyze their own copies.

## License

MIT
