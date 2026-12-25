# Your own brand

Everything that makes the guest and director pages look like yours is in this folder. Change these files and nothing else, so that you can still take updates.

| File | What to change |
|---|---|
| `brand.js` | Your name, the file name of your logo, and the link to your source code. |
| `brand.css` | Your colours and font. |
| `logo.svg` | Your logo, if you have one. It is shown about 30 pixels high on a dark background. A PNG works too. |

You can keep your own copy of this folder outside the repository and have your web server use it for `/brand/`.

## Colours

The pages are always dark, so choose colours that are easy to read on black.

| Name | Where it is used |
|---|---|
| `--brand-accent` | Main buttons, the end of your name, and borders of what needs attention. |
| `--brand-accent-light` | Emphasised words, links, and the outline around whoever is talking. |
| `--brand-accent-second` | Sound meters, and buttons under the pointer. |
| `--brand-on-accent` | Text on main buttons. It must be readable on both colours that buttons get. |
| `--brand-selected` | Background of a chosen option. Use a very dark version of your main colour. |
| `--brand-notice` | Background of the list of waiting guests. Even darker. |
| `--brand-font` | All text. To use your own font, put its file in this folder and add an `@font-face` rule to `brand.css`. |
| `--brand-heading-font` | The emphasised word in headings. |

## Before you publish

- VDO.Ninja is licensed under the AGPL. If you change any code, your visitors must be able to get your version of it, so point `sourceCode` in `brand.js` to it.
- The licence does not cover names and logos. Use your own, not those of VDO.Ninja or of another site that uses this code.
