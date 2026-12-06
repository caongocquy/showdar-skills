// Closed forms for the AUD-01 pilot. Do not translate arbitrary clauses: unknown
// wording, quotes, conditions and extra instructions must reach the usual parser
// unchanged. The fixed projection describes intent; it does not authorize edits.
const REVIEW = /^ra soat (?:ban thay doi nay|ma nguon nay)(?: xem co loi hoi quy khong)?[.?]?(?: chi bao loi,? dung sua (?:tep|ma nguon)[.]?)?$/;
const LOCAL_FIX = /^sua loi (?:kiem tra du lieu )?bieu mau da duyet (?:tren|trong) nhanh hien tai[.]?$/;

export function projectVietnameseRequest(text) {
  const form = text.normalize('NFD').toLowerCase().replace(/\p{M}/gu, '').replaceAll('đ', 'd')
    .trim().replace(/[ \t]+/g, ' ');
  if (REVIEW.test(form)) return 'Review the current changes for regressions.';
  if (LOCAL_FIX.test(form)) return 'Fix the approved form validation bug on the current branch.';
  return text;
}
