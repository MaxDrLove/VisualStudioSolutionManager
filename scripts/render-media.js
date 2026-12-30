// Renders the SVG sources in media/ to the PNG files the Marketplace and the README need.
// Usage: npm run media
const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');

const media = path.join(__dirname, '..', 'media');
// [source SVG, output PNG, output width in pixels]
const targets = [
  ['icon.svg', 'icon.png', 256],
  ['banner.svg', 'banner.png', 2560]
];

for (const [source, output, width] of targets) {
  const svg = fs.readFileSync(path.join(media, source), 'utf8');
  const renderer = new Resvg(svg, {
    fitTo: { mode: 'width', value: width },
    // System fonts give the banner text the same look as GitHub's rendering of the README.
    font: { loadSystemFonts: true, defaultFontFamily: 'Segoe UI' }
  });
  const png = renderer.render().asPng();
  fs.writeFileSync(path.join(media, output), png);
  console.log(`${output}: ${width}px, ${Math.round(png.length / 1024)} KB`);
}
