// Shared public shell additions used by both the server and static Labs exporter.
export function publicPageLayout(html) {
  if (html.includes('data-mode="preview"')) return html;
  const modules=['appearance-settings.js','cake-presets.js','page-background.js','navigation.js'];
  const tags=modules.filter(file=>!html.includes(`src="${file}"`)).map(file=>`<script src="${file}"></script>`).join('');
  return html.replace('</body>',`${tags}</body>`);
}
