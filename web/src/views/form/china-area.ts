import areaData from 'china-area-data/data.json';

/** 省市区级联选项（内置 china-area-data 静态数据包，3 级：省 / 市 / 区县） */
export interface CityOption {
  value: string;
  label: string;
  children?: CityOption[];
}

const areaMap = areaData as Record<string, Record<string, string>>;

let cachedOptions: CityOption[] | null = null;
let cachedNames: Map<string, string> | null = null;

function buildCityOptions(): CityOption[] {
  const provinces = areaMap['86'] ?? {};
  const options: CityOption[] = [];
  for (const [provinceCode, provinceName] of Object.entries(provinces)) {
    const cities = areaMap[provinceCode] ?? {};
    const cityOptions: CityOption[] = [];
    for (const [cityCode, cityName] of Object.entries(cities)) {
      const areas = areaMap[cityCode] ?? {};
      const areaOptions: CityOption[] = Object.entries(areas).map(([areaCode, areaName]) => ({
        value: areaCode,
        label: areaName,
      }));
      cityOptions.push(
        areaOptions.length > 0
          ? { value: cityCode, label: cityName, children: areaOptions }
          : { value: cityCode, label: cityName },
      );
    }
    options.push({ value: provinceCode, label: provinceName, children: cityOptions });
  }
  return options;
}

export function cityOptions(): CityOption[] {
  if (!cachedOptions) {
    cachedOptions = buildCityOptions();
  }
  return cachedOptions;
}

function buildCodeNames(): Map<string, string> {
  const names = new Map<string, string>();
  for (const [code, name] of Object.entries(areaMap['86'] ?? {})) {
    names.set(code, name);
  }
  for (const [key, children] of Object.entries(areaMap)) {
    if (key === '86') continue;
    for (const [code, name] of Object.entries(children)) {
      if (!names.has(code)) {
        names.set(code, name);
      }
    }
  }
  return names;
}

/** 行政区划代码 → 名称（用于展示值与回显） */
export function cityCodeName(code: string): string {
  if (!cachedNames) {
    cachedNames = buildCodeNames();
  }
  return cachedNames.get(code) ?? code;
}

/** 省市区代码数组 → 「省 / 市 / 区」展示文本 */
export function formatCityValue(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0) {
    return '';
  }
  return value.map((code) => cityCodeName(String(code))).join(' / ');
}
