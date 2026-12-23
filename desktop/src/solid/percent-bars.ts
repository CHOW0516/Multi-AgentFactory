// One solid bar for each week, the newest in blue.
import { Group, MeshBasicMaterial } from "three";
import { block, face, paint, printed } from "./shapes";
import type { SolidItem } from "./turntable";

const [SPACING, FULL_HEIGHT] = [0.9, 3];

export function percentBars(points: [string, number][]): SolidItem {
  const chart = new Group();
  const width = points.length * SPACING + 0.3;
  const note = (text: string, color: string, size = 84) => new MeshBasicMaterial({ transparent: true, map: printed(300, 150, (pen) => {
    pen.fillStyle = color;
    pen.font = `600 ${size}px ${getComputedStyle(document.body).fontFamily}`;
    pen.textAlign = "center";
    pen.fillText(text, 150, 104);
  }) });
  block(chart, [width, 0.16, 1.7], [0, 0.08, 0], paint("#f3f5f8"), 0.07);
  points.forEach(([week, percent], index) => {
    const newest = index === points.length - 1;
    const height = Math.max(0.06, (percent / 100) * FULL_HEIGHT);
    const across = (index - (points.length - 1) / 2) * SPACING;
    block(chart, [0.6, height, 0.8], [across, 0.16 + height / 2, 0], paint(newest ? "#1d4ed8" : "#c9d7f3", 0.4), 0.09);
    // A bar too low to carry its number wears it on top.
    const onBar = height > 0.5;
    face(chart, 0.56, 0.28, [across, onBar ? height - 0.06 : height + 0.36, 0.408], note(`${Math.round(percent)}%`, newest && onBar ? "#fff" : "#1e3a8a"));
    face(chart, 0.6, 0.3, [across, 0.1, 0.856], note(week, "#475569", 62));
  });
  return { object: chart, middle: 1.5, ground: [width, 1.9], distance: Math.max(1, width / 5.2) };
}
