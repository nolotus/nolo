import { Language } from "../types";
import en from "./interface/en.json";
import zhCN from "./interface/zh-CN.json";
import zhHant from "./interface/zh-Hant.json";
import ja from "./interface/ja.json";
import de from "./interface/de.json";
import es from "./interface/es.json";

export default {
  [Language.EN]: { translation: en },
  [Language.ZH_CN]: { translation: zhCN },
  [Language.ZH_HANT]: { translation: zhHant },
  [Language.JA]: { translation: ja },
  [Language.DE]: { translation: de },
  [Language.ES]: { translation: es },
};
