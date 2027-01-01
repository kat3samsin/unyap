const staticFiles = new Map([
  ['/', 'index.html'],
  ['/favicon.svg', 'favicon.svg'],
  ['/bricolage-bold.woff2', 'landing/bricolage-bold.woff2'],
  ['/index.html', 'index.html'],
  ['/app.js', 'app.js'],
  ['/caption-source.js', 'caption-source.js'],
  ['/preferences-init.js', 'preferences-init.js'],
  ['/reader.css', 'reader.css'],
  ['/tokens.css', 'tokens.css'],
]);

export const staticFileFor = pathname => staticFiles.get(pathname) || null;
