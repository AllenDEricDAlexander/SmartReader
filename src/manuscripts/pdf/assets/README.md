# PDF code font

`JetBrainsMono.ttf` is the variable upright face of JetBrains Mono, downloaded from
https://github.com/google/fonts/blob/main/ofl/jetbrainsmono/JetBrainsMono%5Bwght%5D.ttf.
It is bundled locally for offline monospaced code. The SIL Open Font License is
included in `OFL-JetBrainsMono.txt`. Chinese text uses the existing bundled
`src/library/assets/NotoSansSC-Regular.ttf` and its license.

`NewCMMath-Book.otf` is the unmodified New Computer Modern Math book face from
https://github.com/typst/typst-assets/blob/main/files/fonts/NewCMMath-Book.otf.
The upstream `NOTICE` is reproduced verbatim in `NOTICE-NewCM.txt`; the applicable
New Computer Modern Math terms are the GUST Font License. This font is loaded
only by the offline PDF Worker and is subset into generated PDFs.
