# PDF.js

The sheet reader uses [Mozilla PDF.js](https://github.com/mozilla/pdf.js) from the [pdfjs-dist 6.3.289 release](https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-6.3.289.tgz). These are the two minified legacy browser modules from legacy/build, with their .mjs extensions renamed to .js for this static server, plus the OpenJPEG, JBIG2 and QCMS WASM decoders. They load from this project when a PDF is opened. The license files are included here and in wasm/.

The package's npm integrity value is `sha512-ZHjSVpDa3D6izMq8/04lvkhkATUmL9px6ChPaXc1k6nU2Mrhlg1/7F0bdUqCwUjw3NsPTfPZsMDUU6ZIcRaeQw==`.
