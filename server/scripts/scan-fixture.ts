/**
 * Make a picture of a page of text, to try the reading of scans and photographs:
 *   npx tsx scripts/scan-fixture.ts <out.png>
 * Turn it into an image-only PDF with any tool (macOS: `sips -s format pdf in.png --out out.pdf`).
 */
import { writeFile } from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';

const out = process.argv[2];
if (!out) throw new Error('usage: scan-fixture.ts <out.png>');
const W = 1240;
const H = 1754;
const cv = createCanvas(W, H);
const g = cv.getContext('2d');
g.fillStyle = '#fbfaf6';
g.fillRect(0, 0, W, H);
g.fillStyle = '#1b1b1b';
const font = (px: number, bold = false) =>
  (g.font = `${bold ? 'bold ' : ''}${px}px "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif`);
// A slight turn, like paper on a scanner glass.
g.translate(W / 2, H / 2);
g.rotate(-0.006);
g.translate(-W / 2, -H / 2);

font(44, true);
g.textAlign = 'center';
g.fillText('차량 운행 및 배차 관리 내규', W / 2, 170);
font(24);
g.fillText('제정 2026. 9. 14. 수송지원반 내규 제7호', W / 2, 225);
g.textAlign = 'left';
let y = 320;
const para = (text: string) => {
  font(27);
  let line = '';
  for (const ch of text) {
    if (g.measureText(line + ch).width > W - 260) {
      g.fillText(line, 130, y);
      y += 44;
      line = ch === ' ' ? '' : ch;
    } else line += ch;
  }
  if (line) g.fillText(line, 130, y);
  y += 64;
};
para(
  '제1조(목적) 이 내규는 수송지원반이 보유한 업무용 차량의 배차 신청, 운행 기록 및 정비 주기에 관한 사항을 정함을 목적으로 한다.',
);
para('제2조(배차 신청) ① 차량을 사용하려는 부서는 운행 2일 전 16시까지 배차신청서를 수송지원반장에게 제출하여야 한다.');
para('② 긴급한 경우에는 당직사관의 승인을 받아 구두로 신청할 수 있으며, 운행 후 24시간 이내에 배차신청서를 제출한다.');
para('제3조(운행 기록) 운전자는 운행을 마친 즉시 운행기록부에 출발·도착 시각, 주행거리, 주유량을 적는다.');
para('제4조(정비 주기) 차종별 정기 점검 주기는 다음 표와 같다.');

const rows = [
  ['차종', '정기 점검', '엔진오일 교환', '비고'],
  ['승용차', '6개월', '10,000km', '주행거리 우선'],
  ['승합차', '4개월', '8,000km', '15인승 이하'],
  ['화물차(2.5톤)', '3개월', '7,000km', '적재함 점검 포함'],
];
const cols = [130, 400, 640, 880, W - 130];
const top = y - 20;
font(25);
rows.forEach((r, i) => {
  const ry = top + i * 58;
  if (i === 0) {
    g.fillStyle = '#e9e6dc';
    g.fillRect(cols[0]!, ry, cols[4]! - cols[0]!, 58);
    g.fillStyle = '#1b1b1b';
  }
  r.forEach((cell, c) => {
    font(25, i === 0);
    g.fillText(cell, cols[c]! + 16, ry + 38);
  });
});
g.strokeStyle = '#333';
g.lineWidth = 1.5;
for (let i = 0; i <= rows.length; i++) {
  g.beginPath();
  g.moveTo(cols[0]!, top + i * 58);
  g.lineTo(cols[4]!, top + i * 58);
  g.stroke();
}
for (const x of cols) {
  g.beginPath();
  g.moveTo(x, top);
  g.lineTo(x, top + rows.length * 58);
  g.stroke();
}
y = top + rows.length * 58 + 90;
para('부칙  이 내규는 2026년 10월 1일부터 시행한다.');

// Scanner noise.
const img = g.getImageData(0, 0, W, H);
for (let i = 0; i < img.data.length; i += 4) {
  const n = (Math.random() - 0.5) * 18;
  img.data[i] = Math.max(0, Math.min(255, img.data[i]! + n));
  img.data[i + 1] = Math.max(0, Math.min(255, img.data[i + 1]! + n));
  img.data[i + 2] = Math.max(0, Math.min(255, img.data[i + 2]! + n));
}
g.putImageData(img, 0, 0);
await writeFile(out, await cv.encode('jpeg', 82));
console.log(out);
