# Fonts, build inputs and redistribution

Inter and Sora are repository-owned build inputs. `client/src/app/layout.tsx` uses
`next/font/local`, retaining `--font-inter`, `--font-sora`, existing `.sora` classes,
normal style, `display: swap`, preload and adjusted Arial fallback. Next emits two
content-addressed WOFF2 files under `/_next/static/media/`; browsers do not need a
font CDN. No dependency package or font download is needed during the build.
Dependency installation and advisory scans still require their own network access.

## Inventory and provenance

Exact machine-readable URLs, commits, file sizes, license hashes and output hashes:
[font manifest](../client/src/fonts/manifest.json).

| Family | Internal version | Included WOFF2 / bytes | Declared UI weights | Coverage |
| --- | --- | --- | --- | --- |
| Inter | 4.001;git-66647c0bb | `Inter-variable.woff2` / 236,444 | variable 100–900 | 2,849 Unicode cmap entries; Latin, extended Latin, Cyrillic, Greek and Vietnamese, including all 1,622 previously supplied characters. |
| Sora | 2.000 | `Sora-variable.woff2` / 49,240 | variable 400–700, preserving the previous 400/500/600/700 selections | 378 Unicode cmap entries; Latin/extended Latin, including all 355 previously supplied characters. |

Inter SHA-256:
`b33cb85c06adfd76d777d9de472c8a33b85154e2e7e686af467387e1e43ed494`.
Sora SHA-256:
`0e65a6701cc0d013c8fed9904787fdbf64dd9014c4c0736f7c732eb978a528a7`.

Sources are pinned files in the official
[Google Fonts Inter distribution](https://github.com/google/fonts/tree/dbfdcd6cf817c18d0ea706577a40d9c490f2d821/ofl/inter)
and [Google Fonts Sora distribution](https://github.com/google/fonts/tree/a926665019d3f7f25c8b1212cecbfa871e70de82/ofl/sora).
Metadata identifies Inter upstream commit
`66647c0bbbe41a850d79d9c76fb13add3378940f` and Sora upstream commit
`7f9a9c5d0ccd1c099cfac420aa27133df1c5fdc4`. The internal Inter version is4.001 even
though its metadata archive URL includes the release label 4.1; these are recorded
separately rather than inventing a new version.

The source TTFs were processed once using FontTools 4.69.1 and Brotli 1.2.1 in an
ignored inspection-tool directory. These tools are not application dependencies or
build prerequisites. Inter's optical-size axis was pinned at 14, matching the
previous Google Fonts weight-only request. Both were compressed to WOFF2 with
`recalcTimestamp=False`; source timestamps, family names and notices were retained.
Sora's underlying variable file supports 100–800; the CSS deliberately exposes the
existing 400–700 selection rather than expanding the product's font preferences.

The transformation recipe is `TTFont(source, recalcTimestamp=False)`, then
`instantiateVariableFont(font, {"opsz": 14}, inplace=True)` for Inter only, followed
by `font.flavor = "woff2"; font.save(output)`. Fetch only the pinned source files
and verify their manifest SHA-256 before regeneration. Review new upstream versions,
coverage, licenses and screenshots explicitly; never fetch a new font during build.

## License and notices

Both families use **SIL Open Font License 1.1**. The complete upstream notices are
preserved byte-for-byte in
[Inter OFL](../client/public/font-licenses/inter-OFL.txt) and
[Sora OFL](../client/public/font-licenses/sora-OFL.txt), and served at
`/font-licenses/inter-OFL.txt` and `/font-licenses/sora-OFL.txt`. `.gitattributes`
prevents checkout line-ending conversion from invalidating their exact hashes.

The Inter license attributes Copyright 2020 The Inter Project Authors; its binary
also retains the upstream Copyright 2016 attribution. Sora attributes Copyright 2019
The Sora Project Authors. The notices identify the respective upstream repositories.
OFL permits bundling/redistribution and modified versions under its conditions;
format conversion counts as a modification. Neither supplied notice declares a
specific Reserved Font Name after its copyright statement. Font names are retained,
no upstream endorsement is asserted, the font software remains under OFL, and the
complete notices must accompany source/deployment packages. Standard Next deployment
must include `public/` and the generated static assets, including these notices.
Do not sell the font files by themselves or omit notices in a custom package.

## Other font sources and exports

The existing dark horizontal SVG logo declares `Poppins, DejaVu Sans, Arial,
sans-serif` inside the image. It contains no font stylesheet or font URL; its
viewer uses installed fonts/fallbacks. That source is unchanged and is not part
of the Inter/Sora build retrieval. No Poppins/DejaVu asset was added.

CodeMirror uses the existing OS monospace stack (with rich Markdown preview styles
using the UI fonts). Inline code, formula editing and printed code also use system
monospace fonts. Slide selectors include Inter/Sora and named OS/Office fonts; their
existing fallback mappings are unchanged. An unavailable named font may substitute
on another device. No selector downloads additional fonts.

The slide list retains Arial, Calibri, Verdana, Tahoma, Trebuchet MS, Segoe UI,
Impact, Georgia, Times New Roman, Cambria, Garamond, Palatino Linotype, Courier New,
Consolas and Comic Sans MS alongside Inter/Sora. Existing substitutes include
Carlito for Calibri and Caladea for Cambria. These are named local/viewer fonts,
not newly bundled or downloaded inputs. Generic system-ui, sans-serif, serif and
monospace stacks remain in use throughout editors and print frames.

Rich DOCX export uses its existing document/theme fonts and Courier New for code;
PPTX records each element's font name; XLSX retains existing font/style metadata.
These exporters do not embed the app's WOFF2 files. Rich PDF print frames use their
existing system-font CSS; slide print frames use named-family stacks without
importing app font faces. External Office/PDF viewers can substitute installed fonts.
Local UI font loading does not establish font embedding or identical exported output.

Only normal font assets were loaded before and after. Italic text continues to use
browser synthesis/system fallback where applicable; no new italic family is claimed.

## Offline delivery and build checks

Production CSP already has `font-src 'self'`; no origin or permission was added.
The worker's existing hashed static-font allowlist accepts the generated WOFF2 MIME
type. Shell v5 replaces the previous v4 shell during upgrade while retaining the
approved content-addressed asset cache and account-scoped IndexedDB drafts. Older
hashed assets may remain for existing tabs; this phase does not broaden caching or
introduce a draft/cache wipe. Private API responses remain excluded.

`scripts/check-font-build.mjs <isolated-client> <ignored-output> deny` requires
installed locked dependencies, no developer dotenv and no `.next`. Its real local
proxy rejects external HTTP/CONNECT; an inherited Node socket/DNS guard refuses
non-loopback connections while allowing local build-worker IPC. In `fonts` control
mode the proxy permits only the two official Google font hosts, demonstrating that
the original native font transport actually uses it. Logs record refused requests,
blocked Node attempts, build status, timings, static routes and asset hashes/sizes.
This is an enforced **build-transport** test, not a machine-wide firewall: native
programs ignoring proxy settings are not OS-filtered by that helper. See the audit
report for the separate managed-network attempt, which also blocked required local
worker traffic and could not serve as a completed external-only OS-isolation test.

The tested local-font builds succeed with required font transports denied. A
nonessential registry lookup was also refused; it did not prevent compilation,
type checking or static generation, and no dependency or lock changed. This is
network independence of the measured build, **not byte-for-byte reproducibility**.
No global firewall, TLS trust store or production setting is changed by the helper.
