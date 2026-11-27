# Timeline Underlay

**Your notes are your timeline.**

Timeline Underlay is a lightweight Obsidian plugin that visualizes dates and date ranges directly underneath your text.

No separate Gantt chart, no task database, no additional workspace. Just write your notes and add dates.

## How it works

Write your notes as you normally would.

```
## Website Launch @1Dec->20Dec
- Finalize design @1Dec->8Dec
- Update documentation @5Dec->12Dec
- Test installation @10Dec
- Publish @15Dec

## Other Things
- Review expenses @3Dec
- Prepare presentation @4Dec->11Dec
```

Timeline Underlay paints a visual timeline underneath each dated line, including headings.

Drag or scroll the ruler to move through time — your text stays put. Use the command **Timeline Underlay: jump ruler to today** anytime.

## Date syntax

| Syntax                    | Meaning                     |
| ------------------------- | --------------------------- |
| `@12Dec`                  | Single day                  |
| `@12Dec->15Dec`           | Date range                  |
| `@12Dec27`                | Date with a two-digit year  |
| `@12Dec2027`              | Date with a four-digit year |
| `@2027-01-12`             | ISO date                    |
| `@2027-01-12..2027-01-15` | ISO date range              |

Dates without a year use the current calendar year. Yearless ranges that cross the new year roll forward — for example `@20Dec->5Jan` becomes Dec 20 through Jan 5 of the next year.

Completed checkboxes and strikethrough text automatically dim their timeline underlays.

## Why Timeline Underlay?

I often need a timeline, but not an entire project management system.

Creating a timeline is easy. Maintaining it separately from my notes is where it becomes work.

Timeline Underlay eliminates that separation. You can have a few dated lines in a large document or use it to plan an entire project. The rest of your text remains ordinary text.

Your notes are still readable without the plugin.

## Works naturally with AI

Since everything is plain text, you can paste your notes into ChatGPT or another AI assistant and ask it to add dates, create a schedule or reschedule activities using the supported date syntax.

Paste the text back into Obsidian and your timeline is updated.

No AI integration or API keys required.

## Installation

### Manual installation

1. Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/lochloch/TimelineUnderlay/releases/latest).
2. Create a `timeline-underlay` folder inside your vault's `.obsidian/plugins/` directory.
3. Copy the three files into that folder.
4. Enable Timeline Underlay in Obsidian's Community Plugins settings.

## Privacy

- No telemetry.
- No network requests.
- No modification of your notes.

## License

MIT