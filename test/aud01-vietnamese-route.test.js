import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bin/showdar.js', import.meta.url));
const review = 'Rà soát bản thay đổi này xem có lỗi hồi quy không. Chỉ báo lỗi, đừng sửa tệp.';
const fix = 'Sửa lỗi kiểm tra dữ liệu biểu mẫu đã duyệt trên nhánh hiện tại.';
const forms = [text => text, text => text.normalize('NFD'), text => text.normalize('NFD').replace(/\p{M}/gu, '').replaceAll('đ', 'd')];

function route(prompt) {
  const cwd = mkdtempSync(path.join(tmpdir(), 'showdar-aud01-'));
  try {
    const output = spawnSync(process.execPath, [cli, 'route', '--stdin', '--json'], { cwd, input: prompt, encoding: 'utf8' });
    assert.equal(output.status, 0, output.stderr);
    return JSON.parse(output.stdout).data;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('direct Vietnamese regression review selects review without requesting a write', () => {
  for (const form of forms) {
    const data = route(form(review));
    assert.equal(data.lifecycle.primary, 'showdar-review');
    assert.equal(data.intent.mutation, 'read-only');
  }
});

test('direct approved Vietnamese form fix on the current branch selects local implementation', () => {
  for (const form of forms) {
    const data = route(form(fix));
    assert.equal(data.lifecycle.primary, 'showdar-implement');
    assert.equal(data.intent.mutation, 'local-write');
  }
});

test('Vietnamese mentions, quotes, conditions and write prohibitions cannot request writes', () => {
  for (const prompt of [
    `"${fix}"`,
    `\`\`\`\n${fix}\n\`\`\``,
    `Tài liệu ghi: "${fix}"`,
    'Đừng sửa lỗi kiểm tra dữ liệu biểu mẫu đã duyệt trên nhánh hiện tại.',
    fix + ' Chỉ báo lỗi, không sửa tệp.',
    fix + '\nKhông được thay đổi mã nguồn.',
    fix + ' nếu chưa được duyệt thì không sửa.',
    fix.replace('đã duyệt', 'chưa duyệt'),
    fix.replace('nhánh hiện tại', 'môi trường sản xuất'),
    fix.replace(/\.$/, '?'),
  ]) {
    for (const form of forms) assert.equal(route(form(prompt)).intent.mutation, 'read-only', prompt);
  }
});
