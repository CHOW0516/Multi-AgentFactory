// Machine and material names are typed by the factory in English. The screens show the factory words in them
// ("CNC Lathe 1", "Aluminium 6061 round bar 20mm") in the chosen language. The saved name never changes, codes
// and numbers stay, and a word that is not here stays as typed.
import { useLocale } from "./locale";

const FACTORY_WORDS: Record<string, [chinese: string, malay: string]> = {
  // Machines
  "cnc lathe": ["数控车床", "Mesin larik CNC"],
  "cnc mill": ["数控铣床", "Mesin kisar CNC"],
  "cnc turning": ["数控车床", "Mesin larik CNC"],
  "cnc milling": ["数控铣床", "Mesin kisar CNC"],
  "cnc machining centre": ["数控加工中心", "Pusat pemesinan CNC"],
  "cnc machining center": ["数控加工中心", "Pusat pemesinan CNC"],
  "machining centre": ["加工中心", "Pusat pemesinan"],
  "machining center": ["加工中心", "Pusat pemesinan"],
  "fiber laser cutter": ["光纤激光切割机", "Pemotong laser gentian"],
  "fibre laser cutter": ["光纤激光切割机", "Pemotong laser gentian"],
  "laser cutter": ["激光切割机", "Pemotong laser"],
  "press brake": ["折弯机", "Mesin pembengkok"],
  "surface grinder": ["平面磨床", "Mesin canai permukaan"],
  "grinder": ["磨床", "Mesin canai"],
  "lathe": ["车床", "Mesin larik"],
  "milling machine": ["铣床", "Mesin kisar"],
  "mill": ["铣床", "Mesin kisar"],
  "drill press": ["钻床", "Mesin gerudi"],
  "drilling machine": ["钻床", "Mesin gerudi"],
  "band saw": ["带锯床", "Gergaji jalur"],
  "welding machine": ["焊机", "Mesin kimpalan"],
  "welding station": ["焊接工位", "Stesen kimpalan"],
  "assembly station": ["装配工位", "Stesen pemasangan"],
  "packing station": ["包装工位", "Stesen pembungkusan"],
  "packing table": ["包装台", "Meja pembungkusan"],
  "qc station": ["质检工位", "Stesen QC"],
  "machine": ["设备", "Mesin"],
  // Materials
  "mild steel sheet": ["低碳钢薄板", "Kepingan keluli lembut"],
  "mild steel plate": ["低碳钢板", "Plat keluli lembut"],
  "mild steel": ["低碳钢", "Keluli lembut"],
  "carbon steel": ["碳钢", "Keluli karbon"],
  "tool steel": ["工具钢", "Keluli perkakas"],
  "stainless steel": ["不锈钢", "Keluli tahan karat"],
  "stainless": ["不锈钢", "Keluli tahan karat"],
  "steel": ["钢", "Keluli"],
  "aluminium": ["铝", "Aluminium"],
  "aluminum": ["铝", "Aluminium"],
  "brass": ["黄铜", "Loyang"],
  "bronze": ["青铜", "Gangsa"],
  "copper": ["铜", "Kuprum"],
  "titanium": ["钛", "Titanium"],
  "nylon": ["尼龙", "Nilon"],
  "round bar": ["圆棒", "bar bulat"],
  "flat bar": ["扁钢", "bar rata"],
  "square bar": ["方棒", "bar segi empat"],
  "hex bar": ["六角棒", "bar heksagon"],
  "bar": ["棒料", "bar"],
  "plate": ["厚板", "plat"],
  "sheet": ["薄板", "kepingan"],
  "tube": ["管", "tiub"],
  "pipe": ["管", "paip"],
  "rod": ["棒", "rod"],
  "busbar": ["母排", "bar bas"],
  "socket screws": ["内六角螺丝", "skru soket"],
  "nyloc nuts": ["防松螺母", "nat nyloc"],
  "screws": ["螺丝", "skru"],
  "bolts": ["螺栓", "bolt"],
  "nuts": ["螺母", "nat"],
  "washers": ["垫圈", "sesendal"],
  "powder coat": ["粉末涂料", "Salutan serbuk"],
  "carton box": ["纸箱", "Kotak karton"],
};
// The longest words first, so "round bar" wins over "bar".
const wordPattern = new RegExp(`\\b(?:${Object.keys(FACTORY_WORDS).sort((left, right) => right.length - left.length).join("|")})\\b`, "gi");

/** A machine or material name in the chosen language. Not for customer names or for a field someone edits. */
export function nameText(name: string, language = useLocale.getState().language): string {
  if (language === "en") return name;
  return name.replace(wordPattern, (word) => FACTORY_WORDS[word.toLowerCase()][language === "zh-Hans" ? 0 : 1]);
}
