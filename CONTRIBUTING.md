# Contributing to workers-lab

Thanks for helping. This page has the general workflow; BGT207 students also read
[the course section](#bgt207-final-project) at the end.

## Ground rules

- Be kind; see the [Code of Conduct](CODE_OF_CONDUCT.md).
- **One pull request = one idea.** A bot PR touches only `bots/<slug>/` and its `reservations/<ID>.json`.
  Engine fixes, docs and tooling go in their own PRs.
- **No secrets, no real identifiers outside your own bot, no student numbers.** See [AGENTS.md](AGENTS.md).
- **Authorized use only.** Your bot may only watch, scan or message what you own or have permission for.
- **Stay inside the free quotas.** No KV write per request, update or tick (use D1, or `cache.incr` on `tgcloud`),
  catch refused writes, and do not poll on short intervals. See
  [knowledge/10](knowledge/10-cloudflare-free-limits.md#rules-that-keep-a-bot-inside-the-limits).

## Step 1: Set up

You need Node.js (the version in `.nvmrc`; 22 or newer works), git, a GitHub account, a free
[Cloudflare](https://dash.cloudflare.com/sign-up) account and Telegram.

```sh
# fork keyvanarasteh/workers-lab on GitHub, then:
git clone https://github.com/<you>/workers-lab && cd workers-lab
npm install
npm run check
```

## Step 2: Propose your vision (Priority #1) or reserve a task

Your **first priority** is proposing your own original, genuinely useful product vision via the **💡 Vision & Own Idea Proposal** issue template (`WRK-30` / `WPT-20`). These two tracks are open to everyone: after approval add `reservations/WRK-30-<your-github>.json` (or `WPT-20-…`). Alternatively, pick a multi-feature seed in [tasks/TASKS.md](tasks/TASKS.md) that is still available and claim it with one file (`reservations/<ID>.json`), opening a PR titled `reserve: WRK-xx`. Trivial 10–100 line single-command bots are not accepted; every PR must deliver a cohesive, tested, multi-feature system.

## Step 3: Create your bot

```sh
git switch -c feat/<slug>
npm run new-bot -- <slug>
```

This creates `bots/<slug>/workers/` (an engine module) and `bots/<slug>/tgcloud/` (a Telegram Serverless
project), both already working. Follow [knowledge/07-deploy.md](knowledge/07-deploy.md) to run them.

## Step 4: Build, test, check

```sh
npm run check                       # everything CI runs
npm run check -w bots/<slug>/workers
```

## Step 5: Open the pull request

Fill in every section of the PR template, including **How it works** and the **proof video** link. CI must be
green. Answer review questions in the PR thread.

## Licence

By contributing you agree that your contribution is licensed under the [Apache License 2.0](LICENSE).

## BGT207 ve MYO062 Final Projesi (Türkçe Yönerge)

Bu depo hem açık kaynak topluluk katkılarına hem de İstinye Üniversitesi **BGT207 Firewall Solutions** (`WRK-01`–`WRK-14`, `WRK-30`) ve **MYO062 İleri Sızma Testi** (`WPT-01`–`WPT-09`, `WPT-20`) derslerinin final projelerine açıktır. Her iki derste de final ağırlığı **20 puan Cloudflare Workers + 20 puan Telegram Serverless = 40 puan** olup, güçlü vizyon ve kaliteli PR'lar için **+10 ek bonus puan** verilir.

> **Birinci Öncelik — Kendi Vizyonunuzu Önerin:** İlk önceliğimiz, öğrencilerin kendi özgün ürün vizyonlarını önermesidir! Önce **"💡 Vision & Own Idea Proposal"** issue şablonuyla kendi fikrinizi önerin (`WRK-30` / `WPT-20`) ya da katalogdan birleştirilmiş çok-özellikli bir başlık seçip kendi vizyonunuzla genişletin. **10–100 satırlık basit tek-komutluk botlar kabul edilmez**; gerçek bir problemi çözen, çok özellikli, test edilmiş ve işe yarar sistemler beklenir.

> **Önemli:** İki dersi birden alan öğrenciler iki **farklı** fikir seçip iki ayrı PR açmalıdır (biri `WRK-xx`, diğeri `WPT-xx`). Öğrenci numaranızı hiçbir dosyaya, commit'e veya PR'a **yazmayın** (yalnızca ad + GitHub kullanıcı adı).

### Adım adım teslim süreci

1. **Vizyon öner & Görev ayırt (`reserve:` PR):** Öncelikli olarak kendi vizyonunuz için "Vision & Own Idea Proposal" issue'su açıp onay alın (`WRK-30` / `WPT-20`; bu iki alan herkese açıktır, dosya adı `reservations/WRK-30-<github>.json` olur), veya [tasks/TASKS.md](tasks/TASKS.md) listesinden boş bir kimlik seçin (`WRK-00` eğitmen örneğidir, alınamaz). Yalnızca `reservations/<ID>.json` dosyasını ekleyen `reserve: <ID>` başlıklı bir PR açın.
2. **İskeleti oluştur:** `npm run new-bot -- <slug> --id <ID> --course <BGT207|MYO062> --github <kullanici>` komutu hem `bots/<slug>/workers/` hem de `bots/<slug>/tgcloud/` klasörlerini üretir.
3. **Bölüm 1 — Cloudflare Workers (20 puan):** Botunuzu `@workers-lab/engine` modülü olarak geliştirin. En az **3 sunucusuz özelliği** anlamlı bir amaçla kullanın (KV, D1, R2, Queues, Cron, Inline Keyboard/Callback, Mini App Endpoint, Workers AI, Cloudflare Access / Tunnel, Durable Objects).
4. **Bölüm 2 — Telegram Serverless `tgcloud` (20 puan):** Aynı fikri `bots/<slug>/tgcloud/` altında geliştirin (`handlers/`, `tasks/` içinde queue veya schedule, `schema.js` tablosu ya da endpoint + Mini App). `/privacy` ve `/forget` komutları zorunludur. İki platform aynı bot token'ını **paylaşamaz** — BotFather'dan iki ayrı test/proje botu oluşturun.
5. **Güvenlik kuralları (engelleyici):**
   - Token, şifre veya `.dev.vars`/`.tgcloud` dosyalarını asla commit etmeyin ve ekranda göstermeyin.
   - Tüm gelen webhook'lar doğrulanır, bilinmeyen/geçersiz girdiler reddedilir (`fail closed`), yönetici komutları `adminOnly` arkasındadır.
   - Harici URL'lerde `isPublicTarget` + kendi izin listeniz (`allow-list`) zorunludur.
   - `/privacy` ve `/forget` ile veri minimizasyonu sağlanır; saklanan tablolar `bot.json` içinde `dataStored` alanında listelenir.
6. **Dokümantasyon ve testler:** `bots/<slug>/bot.json` ve `bots/<slug>/README.md` (problem, kullanıcılar, Mermaid mimari diyagramı, saklanan veriler, tehdit modeli, çalıştırma/yayınlama, sınırlar) eksiksiz doldurulur; iki platform için de birim testleri yazılır ve `npm run check` yeşil olmalıdır.
7. **Kanıt videosu (3–5 dk, liste dışı YouTube veya Drive):** Her iki botun canlı çalıştığını, her ikisinde de reddedilen/kötüye kullanım senaryosunun engellendiğini, Cloudflare dashboard log/analitik ekranını ve `tgcloud status` çıktısını gösterin. Ekranda token görünmemelidir.
8. **PR aç:** PR şablonundaki **"How it works"** bölümünü kendi cümlelerinizle doldurun ve inceleme sorularını yanıtlayın.

### MYO062 İleri Sızma Testi ek kuralları (`WPT-01`–`WPT-20`, engelleyici)

1. **Önce kapsam (Scope first):** Hedefe dokunan her özellik yapılandırılmış kapsam izin listesini kontrol eder; kapsam boşsa hiçbir işlem çalışmaz.
2. **Cloudflare ve tgcloud'dan yalnızca pasif / lab-only:** Port taraması, kaba kuvvet (brute force), sömürü (exploitation) veya trafik seli yasaktır. Aktif adımlar yalnızca kendi yerel lab VM'lerinize (Linux / Windows / Android) karşı yürütülür.
3. **Angajman kuralları (Rules of Engagement):** Nelerin kapsamda olduğu, nelere asla dokunulmayacağı ve bulguların nasıl raporlandığı `bots/<slug>/README.md` içinde açıkça yazılır.
4. **Gizli kanıtlar:** Bulgular ve yakalanan callback'ler yalnızca admin kimliklerince okunabilir şekilde tutulur, `/forget` ve saklama süresi temizliği ile silinir.
5. **Denetim kaydı (Audit log):** Hedefe dokunan her eylem (kim, ne, hangi hedef, ne zaman) loglanır ve hız sınırına (`rate limit`) tabidir.

### Ücretsiz kota kuralları (her iki ders)

İstek, güncelleme veya cron başına KV'ye yazmayın (D1, tgcloud'da `cache.incr` kullanın), reddedilen yazmaları yakalayın ve kısa aralıklarla yoklama (polling) yapmayın. Ayrıntı: [knowledge/10](knowledge/10-cloudflare-free-limits.md#rules-that-keep-a-bot-inside-the-limits).

### Değerlendirme ölçütü — 40 puan (20 Workers + 20 tgcloud, ikisi de zorunlu)

| Ölçüt | Workers (20) | tgcloud (20) | Kanıt |
|---|---:|---:|---|
| Tasarım: zamanında rezervasyon, problem, diyagram, tehdit modeli, `bot.json` | 3 | 2 | Birleştirilmiş `reserve:` PR'ı, README |
| Çalışır ve canlı: komutlar çalışıyor, kanıt videosu | 6 | 6 | Video, canlı test |
| Anlamlı sunucusuz özellikler (Workers ≥ 3, tgcloud ≥ 2) | 4 | 4 | Kod + `bot.json` |
| Güvenlik kuralları (temel 10 kural + MYO062 için 5 ek kural) | 5 | 5 | İnceleme, testler, videodaki ret senaryosu |
| Testler + yeşil CI | 2 | 2 | GitHub Checks |
| Açıklayabilme ("How it works" + inceleme yanıtları) | — | 1 | PR yazışması |
| **Toplam** | **20** | **20** | |

- **Kabul kapısı:** Eksik kalan yarı kendi 20 puanından **0** alır. Canlı bot + kanıt videosu + yeşil CI olmadan puan verilmez.
- **Bonus (+4 puana kadar, toplam 40 tavanı aşmaz):** Admin sayfasında Cloudflare Access e-posta politikası, Mini App, `knowledge/` sayfası katkısı, bir sınıf arkadaşının PR'ına nitelikli inceleme veya ayrı PR ile engine düzeltmesi.

### Okuma listesi

Başlamadan önce `knowledge/` rehberlerini okuyun (`knowledge/00-overview.md` – `knowledge/09-pentest-scope.md`).


### Telegram Serverless bekleme listesi

BGT207 ve MYO062 için teslim 17 Aralık 2026 saat 23.59. Bekleme listesindeysen
Workers ve tgcloud kodunu, yeşil CI sonucunu ve 3–5 dakikalık kanıt videosunu aynı
PR ile teslim et. Workers canlı demosunun yanında tgcloud kodunu
`npm run dev:tgcloud -- <slug>` ile özel test botunda göster. Başarılı bir akışı
ve reddedilen bir isteği kaydet. `tgcloud status` yerine bekleme listesi ekran
görüntüsünü ekle ve kişisel bilgileri kapat. Mini App gibi yerelde desteklenmeyen
özellikler için kod ve tekrarlanabilir test sonucu yeterlidir.

Bu yol, kabul kapısındaki canlı tgcloud botu ve `tgcloud status` şartının yerine geçer.
Bekleme listesi tek başına puan kaybına yol açmaz. 20 Workers ve 20 tgcloud
dağılımı geçerlidir. Serverless erişimi olan öğrenciler canlı dağıtım yolunu
izler. Staging sırasında bulunan platforma özgü sorunlar için öğrenciye
bildirimden itibaren 48 saat düzeltme süresi tanınır.

[Kurulum ve yerel test](knowledge/06-tgcloud.md#bekleme-listesindeyken-yerel-telegram-testi)
