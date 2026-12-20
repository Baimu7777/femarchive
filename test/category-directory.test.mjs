import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

test('a synced post is reachable through the current directory and existing category URLs', t => {
  if (spawnSync('hugo',['version']).error?.code === 'ENOENT') return t.skip('Hugo unavailable');
  const dir = mkdtempSync(join(tmpdir(), 'category-directory-'));
  t.after(() => rmSync(dir, {recursive:true,force:true}));
  for (const folder of ['layouts/_default','content/posts']) mkdirSync(join(dir,folder),{recursive:true});
  for (const file of ['layouts/categories/terms.html','layouts/partials/reading-groups.html',
    'layouts/partials/reading-categories.html','data/reading_categories.json']) cpSync(file,join(dir,file));
  writeFileSync(join(dir,'hugo.toml'), 'baseURL = "https://example.org/"\n');
  writeFileSync(join(dir,'layouts/_default/baseof.html'),'{{ block "main" . }}{{ end }}');
  writeFileSync(join(dir,'layouts/_default/term.html'),'{{ define "main" }}{{ range .Pages }}{{ .Title }}{{ end }}{{ end }}');
  writeFileSync(join(dir,'content/posts/261111.md'),'---\ntitle: 同步测试\ncategories: [时姃短评, Herstory]\n---\n正文');
  execFileSync('hugo',['--quiet'],{cwd:dir});
  const html = readFileSync(join(dir,'public/categories/index.html'),'utf8');
  assert.doesNotMatch(html,/classic-article-categories|term-grid--decorative/);
  for (const label of ['时姃短评','Herstory']) {
    assert.ok(html.includes(label),label);
    assert.match(html,/同步测试/);
    const path='/categories/'+label.toLowerCase()+'/';
    assert.match(readFileSync(join(dir,'public',path,'index.html'),'utf8'),/同步测试/);
  }
});
