import { createClient } from "@servision/api-client";
import { useMemo, useState } from "preact/hooks";
import { API_URL } from "./config.ts";
import { GuestPage } from "./GuestPage.tsx";
import { type Lang, loadLang, saveLang, translator } from "./i18n.ts";
import { parseTableToken } from "./route.ts";

export function App({ pathname = window.location.pathname }: { pathname?: string }) {
  const client = useMemo(() => createClient({ baseUrl: API_URL }), []);
  const [lang, setLang] = useState<Lang>(loadLang);
  const token = parseTableToken(pathname);

  function toggleLang() {
    const next: Lang = lang === "sq" ? "en" : "sq";
    saveLang(next);
    setLang(next);
  }

  if (token === null) {
    const t = translator(lang);
    return (
      <div class="app">
        <header class="head">
          <h1>Servision</h1>
          <button type="button" class="lang" lang={lang === "sq" ? "en" : "sq"} aria-label={t("switchLang")} onClick={toggleLang}>
            {t("langShort")}
          </button>
        </header>
        <main class="main">
          <section class="state-panel">
            <h2>{t("noTableTitle")}</h2>
            <p>{t("noTableBody")}</p>
          </section>
        </main>
      </div>
    );
  }
  return <GuestPage client={client} token={token} lang={lang} onToggleLang={toggleLang} />;
}
