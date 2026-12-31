# Bundles and the MCP server

Both work on ProPresenter's files (`.pro` presentations, `.probundle` bundles and
more), never through the ProPresenter app and never on its database. Both use
the [`propresenter-bundle`](https://github.com/capitalchurchtech/propresenter-bundle)
package, which `npm install` fetches from GitHub. It reads files using the
community ProPresenter schema; it is not supported by Renewed Vision, and a
ProPresenter update can change what these files hold.

## Bundles

Off by default (Settings › Features › Bundles). The first time, it asks for a
**Packs folder**: where your church's own templates and skills live. The default
is `./data/probundle-packs`. It must be under `./data` or outside Refrain's
folder, so nothing of yours can be committed to Refrain by accident.

### Opening a file

- **From the library**: search by name over Refrain's index (files up to 64 MB).
- **From a file**: a `.pro` or `.probundle` on this computer, up to 300 MB.
- **From Claude**: the working copies an assistant is changing through the MCP
  server, and presentations it built with `refrain_build_from` or
  `refrain_workspace_to_presentation`, the newest 20. Script builder bundles
  aren't listed; open them with **From a file**.

Refrain keeps the last six files you opened for an hour, in memory only.

### Themes

ProPresenter's theme export holds every theme it has, and most are not the
church's. Under **Themes Claude may use**, upload that export (a `.protheme`,
up to 64 MB). Refrain splits it into one file per theme, each with its own
pictures, and keeps them in `<packs folder>/themes/`. Nothing in your file or in
ProPresenter changes.

- **Look** draws a theme's slides, so you can see what you are choosing. The
  export itself has no preview.
- **The tick** says which themes Claude may use through the MCP server. Every
  theme starts unticked. Uploading the same theme again keeps its tick; a theme
  of the same name with different content is a new entry, unticked.
- **Remove** takes a theme out of the library.

The tick only limits the MCP server. It does not hide a theme from Look, and it
does not change ProPresenter's own themes.

### What you see

- **Slides**: every slide drawn, in a grid grouped as the presentation is, with
  its arrangements above. **Size** sets slides per row. **Rough out** outlines
  the boxes. Slides are drawn with this computer's fonts, so a line can break
  differently on ProPresenter's computer.
- **Click a slide** to see it large, with its layers front to back, its media
  and macros, its notes, and anything Check found. ← and → move between slides,
  Esc goes back.
- **Check** lists what will go wrong on import: missing media, fields the reader
  doesn't understand, and text likely to overflow its box. The line and fit
  checks are a rough guess until there is a font table for your church's fonts.
  The screen opens on Check when a file has a problem.
- **Compare** any two open files, such as a file as imported and the same file
  after someone fixed it by hand: groups, arrangements, slides added and
  removed, and every change per slide.

An open working copy is redrawn within a couple of seconds of each change, on the
same slide.

### What it touches

Bundles never changes a file you open and never talks to ProPresenter. Pictures
come from the bundle itself or, for other files, from ProPresenter's workspace on
this computer. A video shows its first frame if `ffmpeg` or macOS Quick Look can
make one. It writes a cache of the pictures it shows, in
`data/probundle-staging/pictures`, cleared of anything unused for a week when
Refrain starts, and the theme library in your packs folder (see Themes).

It refuses to open files while something is on the screens or performance mode
is on (unless that is only because ProPresenter isn't answering), and each file is read off Refrain's main thread with a 30-second limit,
so a large bundle can't hold up anything live.

## The MCP server

`npm run mcp` starts an [MCP](https://modelcontextprotocol.io) server over stdio,
for Claude or another assistant on the same computer. It never talks to the
ProPresenter app, so it works on a computer without ProPresenter, and it doesn't
need Refrain's web server running. It reads `config.json` on every call, so
changes in Settings apply straight away.

### The MCP screen

The **MCP** key in the rail is on by default (Settings › Features › MCP). The
screen shows the slides Claude is changing. Connecting Claude is in Settings,
and the screen links there until something is connected.

**Connect Claude.** Open **Connect Claude**, under the MCP switch on Settings ›
Features. Press **Connect** beside Claude Code or the Claude desktop app, then
quit that app and open it again. Connect adds one entry named `refrain` to the
app's settings (`~/.claude.json`, or `claude_desktop_config.json`), leaves every
other setting as it was, and keeps the old file beside it as `.before-refrain`.
A settings file that isn't readable JSON is left alone. The entry points at the
copy of Refrain you pressed it in, so Claude and the MCP screen see the same
working copies. **Test the server** starts it and counts its tools. **Things to
ask** holds a few example requests.

What Claude reads from your files is sent to Anthropic.

**Church pack.** **Import church pack**, under **Connect Claude**, sets up a
computer from one zip: `conventions.json`, `skills/<name>/SKILL.md`, each
skill's examples in `skills/<name>/files/`, and `pack.json`
(`"format": "refrain-church-pack"`, `"version": 1`). It is unpacked into the
church folder. A zip holding anything else, a link, or more than the size limits
(250 MB zipped, 500 MB unpacked) is refused whole. A file it would change keeps
the one before in a `.history` folder beside it. After importing, Refrain lists
what arrived and which of the conventions' `fonts` and `requiredMacros` this
computer is missing. Macros are checked only where a ProPresenter workspace can
be read.

Claude is told to start with the church's skills: the server's instructions and
`refrain_setup_status` name them. `refrain_read_skill` gives each example's
path, which Claude opens with `refrain_open`, reads slide by slide with
`refrain_read_slide` and looks at with `refrain_preview_slide` (needs
Refrain.app built on this Mac).

**Line breaks and marks.** `refrain_preview_slide`, `refrain_check`, the result
of an edit and the gold triangle on the MCP screen report, from the lines as
drawn: a word (or very short pair) alone on a last line, a line ending on an
article, preposition or conjunction, a break at a hyphen or inside a scripture
reference or what looks like a name, and very uneven lines. The rules are
English and are judgement calls: a name is guessed from its capitals. All of it
needs Refrain.app built on the Mac.

A church can also say where a small picture, such as a quotation mark, belongs.
Put this block in any skill's `SKILL.md` (sizes in slide pixels):

````
```refrain-checks
{"marks": [{"picture": "quote", "gap": 40, "tolerance": 8}]}
```
````

`picture` is part of the picture box's name or file. `gap` runs from the bottom
of what is visible in it to the top of the capitals on the words' first line,
and its visible left edge should meet the first letter. `from_width` and
`to_width` limit a rule to marks of that visible width, and `from_cap` and
`to_cap` to words whose capitals are that tall. The first rule that matches is
used. The finding gives the x and y to move it to.

The same block can name two group prefixes whose groups must hold the same
slides in the same order (`"twins": [["(FS)", "(T)"]]`), and a quotation rule
(`"quotes"`): from `long_from_lines` drawn lines on the first of the pair, the
long layout, else the short one, told apart by the height of the capitals
(`full.short_from_cap`, `full.short_cap`, `full.short_width`,
`thirds.short_from_cap`).

A slide one of the pair has on purpose is named in `twin_only`
(`[{"group": "(T)", "labels": ["Verse"], "square_picture_from": 600}]`): in a
group of that prefix, under one of those labels, with a square picture at least
that wide. It is left out of pairing and of the count.

**Fixing breaks.** `refrain_fix_breaks` moves typed line breaks on a working
copy so the rules above hold, without changing a word or a style, then moves the
highlight bars and marks to match, and lists what it could not fix. Changing a
box's words or a slide's label also resizes the highlight bar behind them. A
presentation built from another keeps its arrangements. Check also reports words
that are cut off, run past their highlight, or use a character their font lacks.
On a computer that can't draw slides, breaks and highlight widths come from
estimated widths (Refrain says so), marks are not moved, and check reports that
it could not look.

**The whole deck.** `refrain_contact_sheet` shows numbered slides, up to 42 to a
picture. It needs Refrain.app built on this Mac.

**Characters a font gets wrong.** Refrain flags a character a font lacks. Where a
font claims a character and draws it wrongly, name it in the church folder's
`refrain-checks` block, using the font's own name:

```json
{ "glyphs": [{ "font": "ExampleFont-Italic", "wrong": "ôî" }] }
```

This reads each box's main font, not a second font used for part of its words.

Refrain also keeps a few things said as one on one line ("one another", a
helping verb and its verb, "this" and its noun). A church can add its own:

```json
{ "keep_together": ["sing by the river"] }
```

A slide that one look always has after another is a `follow` rule:

```json
{ "follow": [{ "group": "(A)", "after": "Point", "label": "Blank" }] }
```

Check flags a "Point" slide in an "(A) …" group with no "Blank" straight after
it, and doesn't ask the other look for that Blank. Where the other look has its
own Blank at that place, the two pair as usual.

A typed line break with nothing wrong with it is never moved. Check also reports
words running into a small picture such as a logo, reaching the side of the
slide, or wrapping below their highlight. `type_size` can be changed on its own.

`words: ""` empties a box. Check lists what to act on under findings, and sums up
unnamed boxes, object order and unread fields under housekeeping.

**Pictures and copied slides.** `refrain_edit_boxes` replaces the picture in a
box from a file on this computer and crops it to the box's shape with
ProPresenter's own crop, so nothing is stretched (`picture_fit`,
`picture_focus`). `refrain_edit_slides` `insert` copies a slide in from another
presentation or bundle, such as a skill's example, with its pictures. Refrain
downloads nothing: the assistant supplies the file.

**Conventions.** Under **Connect Claude** you can paste a conventions file: how
your church names its groups, looks and arrangements, which macros particular
slides carry, and rules in words. It is JSON with
`"format": "refrain-conventions"` and `"version": 1`, up to 256 KB, exported by
whatever builds your files. **Save** keeps it as `conventions.json` in the
church folder (the packs folder), the one before it as
`conventions.previous.json`, and **Remove** sets it aside as
`conventions.removed.json`. Claude reads it with `refrain_read_conventions`,
and what it reads is sent to Anthropic. The preview uses its group names to find
a slide's twin when they match the file; otherwise it matches as below.

**Preview.** When Claude makes or builds a presentation, its slides appear here
and are redrawn a couple of seconds after each change, keeping the slide you
have selected.

- **File**, beside the screen's title, picks a working copy or built file, or
  **Follow Claude's latest change**. **Show file in Finder** sits with it.
- **Item** lists the playlist the presentation was copied from, its items in
  order under its headers, read from that `.proplaylist` file. One that has no
  working copy is shown as it is in the file and is not changed. A presentation
  opened on its own, or built by Claude, is the only item. Playlists in
  ProPresenter's own library are not listed here.
- Slides sit under their group's name and colour. The **Arrangement** menu
  starts on the arrangement that plays (the playlist item's, else the one the
  file has selected) and offers **Master** (every slide, by group). A repeated group
  shows again. Slide numbers are always the file's, the ones Claude uses.
  Backgrounds carried from an earlier slide follow the file's order.
- The large picture sits beside the grid. Arrow keys step through the slides.
- Changed and new slides are marked, and the selected one shows **As it was**.
- A box whose words are cut off, a missing font and a missing picture put a
  gold triangle at the slide's top left, and are named under the large picture.
- To tell Claude which one you mean, click a slide, or **Cmd-click** a box on
  the large picture (Cmd-click more to add; Ctrl-click on Windows). A line above
  the slides shows what is selected, with **Clear**; Escape clears too. Then
  say "this one is cut off": Claude reads the selection with
  `refrain_get_selection`. It stops being given after 30 minutes, or once the
  file changes while the screen is closed. Cmd-click also copies a one-line
  reference with the ids, to paste into any chat.
- **Show file in Finder** finds the file to import with ProPresenter's
  File › Import.

Under the large picture, a strip names the slide's group and its label, on the
label's ProPresenter colour; the tiles carry the label the same way.

**The same slide in another look.** Where a file holds each slide more than once
(full screen and lower thirds, or one card per service), the selected slide is
outlined gold and its twins blue. The large pictures of every look are stacked
in the file's order, each with its look's name, and clicking a blue one selects
it. Such a file opens on **Master** (every slide, by group). The looks are the
arrangements that share no group, or else groups tagged in brackets such as
`(A) Talk` and `(B) Talk`. Slides pair by label; where a label repeats, by their
words, or by position when both looks have it the same number of times. A slide
with no sure match has no twin and shows one preview. Twins are found within one
presentation, not across presentations in a playlist.

#### How close the preview is

The pictures are drawn by a small Swift tool using macOS's own text system,
which ProPresenter is built on. It is built with Refrain.app
(`scripts/build-mac-app.command`). Without it the screen falls back to the
drawing Bundles uses, and says so. The preview has **not yet been compared with
ProPresenter side by side**, so import and look before you rely on it. It does
not show Looks, transitions, props, anything a macro changes, or video beyond
the first frame, and a font this computer doesn't have is substituted.
Shrink-to-fit text may differ slightly in size.

### Connecting by hand

**Connect by hand**, under **Connect Claude** in Settings, gives both of these with your own paths.
For the Claude desktop app, add this to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "refrain": {
      "command": "node",
      "args": ["/Users/you/Refrain/server/mcp/index.js"]
    }
  }
}
```

For Claude Code, run this:

```bash
claude mcp add --scope user refrain -- node ~/Refrain/server/mcp/index.js
```

If Node isn't on the assistant's path, give the full path to `node` instead.

### Ground rules

- It opens only `.pro`, `.probundle`, `.protheme` and `.proplaylist` files, and
  the picture, video or sound files you give it to add, up to 1.5 GB.
- A theme opens only if it is ticked in Bundles › Themes, wherever the file is.
  Refrain recognises it by what is inside, not its name or place. An unticked
  theme is refused, and so is an export holding several themes: upload it in
  Bundles first. Because of this, a theme file a skill carries has to be ticked
  too.
- It never opens anything inside ProPresenter's `Workspaces` folder or any folder
  named `Database`, checked again after following links.
- It never changes the file you point it at. Changes happen on a working copy in
  `data/probundle-staging/copies/`, every change is checked before it is saved,
  and a set of changes is saved together or not at all.
- A new file never replaces an existing one; it gets a number ("name 2"). The
  only files it rewrites are its own working copies and a skill's `SKILL.md`,
  whose previous version is kept in `.history`.
- It never writes to ProPresenter's library or workspace. You bring the result in
  with ProPresenter's File › Import.
- A file holding fields the reader doesn't understand is copied for changing only
  when Refrain can show that rewriting it loses nothing. Otherwise it can be
  read but not changed.
- Unlike the Bundles screen, it doesn't check whether something is live. It works
  on files, so it never touches the screens.

### Tools

| Tool | Reads or writes | What it does |
|---|---|---|
| `refrain_setup_status` | Reads | What is set up, what is missing, and the setting that fixes each |
| `refrain_open` | Reads | A presentation, bundle, theme or playlist, slide by slide; `inside` opens a presentation a playlist carries |
| `refrain_read_slide` | Reads | One slide in full: boxes, words, fonts, media, macros, actions |
| `refrain_preview_slide` | Reads | A picture of one slide, with words that are cut off and fonts or pictures that are missing. Needs the Swift tool above |
| `refrain_check` | Reads | What will go wrong on import, plus boxes with no name or a shared name |
| `refrain_plan_change` | Reads | The plan before a file is made: which ProPresenter wrote each source, media links that point into one computer's folders, and the target version. Approve or modify it |
| `refrain_make_copy` | Writes | A working copy to change |
| `refrain_edit_boxes` | Writes | Box changes on a working copy: words, font, size, colour, alignment, spacing, position, rotation, fill, outline, shadow, hidden, locked, order |
| `refrain_edit_slides` | Writes | Slide changes on a working copy: label, colour, on or off, background, group, order, copy, delete, macros, media, actions, notes, transitions, groups and arrangements |
| `refrain_build_from` | Writes | A new presentation from existing slides, or from a theme's slides as masters, with new words |
| `refrain_read_workspace` | Reads | What your ProPresenter knows by name: macros, Looks, labels, groups, props, messages, timers, stage layouts, clear groups, playlists |
| `refrain_workspace_to_presentation` | Writes | Stage layouts or props as an ordinary presentation you can import |
| `refrain_list_themes` | Reads | The themes ticked in Bundles › Themes, each with the path to open or build from |
| `refrain_list_skills`, `refrain_read_skill` | Reads | Your church's skills |
| `refrain_save_skill`, `refrain_file_away` | Writes | Save a skill (the previous version is kept), or file a reference file with one |
| `refrain_list_script_types`, `refrain_preview_script` | Reads | The script builder (below) |
| `refrain_parse_script`, `refrain_update_script_draft`, `refrain_build_script_bundle` | Writes | The script builder (below) |

The workspace is read from ProPresenter's content folder on this Mac (never the
database beside it), or from a copy of a workspace's `Configuration` and
`Playlists` folders kept in your packs folder under `workspace/`.

### Plan first

`refrain_make_copy`, `refrain_build_from`, `refrain_workspace_to_presentation`
and `refrain_build_script_bundle` refuse until `refrain_plan_change` has made a plan the person approved. The plan
names the files used, which ProPresenter wrote each one, and how many media links
point into one computer's folders, then asks about media (stay, travel or none)
and offers Approve or Modify. A plan covers only the files listed in it, and
approval is a separate call after the person has seen it. A file newer than the
target version asks first. The templates the script builder and
`refrain_workspace_to_presentation` start from are not checked. The target version is assumed: 21 through January
2027, then 22 (`defaultTarget` in `server/mcp/compat.js`). Mixing sources from
different versions asks first. Changing an answer sends the plan back for a yes.
Plans are kept in memory, so a restart asks again. The script builder also keeps
its own questions. `refrain_check` notes which ProPresenter wrote a file and any
media linked by folder.

### Skills

A specific job (a sermon deck, tidying a theme, anything) is a **skill**: written
instructions with reference files, kept in your packs folder as
`skills/<name>/SKILL.md` and `skills/<name>/files/`. The same folder works as a
Claude skill, and each skill is also offered as an MCP prompt. Changing how a job
is done means editing its skill, not Refrain.

### The script builder

Turns a play's script (a skit, a kids' service, a camp night) into a bundle made
from your booth's own slides: one slide per line, labelled with who says it in
their colour; a Scene Notes slide for each stage direction; a slide for each
picture, background, video and sound; and cue slides for the sound desk.

It needs Bundles switched on with a packs folder, and a **pack** for each kind of
show at `<packs folder>/<church>/scripts/<kind>/`, holding a `template.pro` your
booth built (one slide of each kind) and a `recipe.json` naming those slides and
the cast colours. Refrain ships no packs; they are your church's own.

A build waits until a person has chosen the cast's label colours and said whether
the show reuses a title, verse or logo slide. A reused title slide is placed for
you; a reused verse or logo slide is not yet, and the checklist says where to put
it by hand. Built bundles go to `data/probundle-staging/`.
