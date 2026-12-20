# NAPL — Native Android Port List

**Discover, explore, and compare native game ports available on Android.**

NAPL is a community-driven catalog of native Android game ports. It brings together information about ports, supported platforms, community ratings, and real-device compatibility reports.

## How it works

### Game catalog

The catalog is maintained separately in the private [NAPL-Data repository](https://github.com/Fe2rr/NAPL-Data). Its internal data is processed into a public JSON snapshot containing game entries, ports, metadata, and device information. The snapshot and its metadata file are published as static assets.

When the website starts, its JavaScript application requests the small catalog metadata file to identify the current catalog version. It then downloads the corresponding JSON catalog, validates and normalizes the entries, and builds the data used by search, filters, game pages, and port listings. The versioned catalog URL can be cached by the browser; when the catalog changes, its version changes too, so visitors can receive the updated data without downloading it on every visit.

The public catalog is static. Visitors do not query the private NAPL-Data repository, its internal catalog state, or a live database just to browse games and devices.

### Community data and reports

Data that changes through user activity is handled separately from the static catalog through Supabase Edge Functions and PostgreSQL functions.

- **Ratings:** the website requests a voting token, then sends votes or vote removals to the ratings function. The backend validates the token and vote, stores the result, and returns aggregated ratings for ports.
- **Device compatibility:** the website queries reports by device, chipset, or port. When a user submits a test, the compatibility function validates the port, device, performance status, port version, and input methods before saving it. The backend uses a hashed report token for report ownership and deletion.
- **Link reports and popularity:** dedicated backend functions receive broken-link reports and record eligible game visits. These operations are kept separate from downloading the public catalog.

This separation keeps the large, mostly read-only catalog cacheable while sending votes, compatibility submissions, and other user activity to backend services. Compatibility reports are community test results, not guarantees; performance can vary with the device, Android version, drivers, port version, and settings.

### Browser-side state

The website itself is a static single-page application built with HTML, CSS, and JavaScript. Navigation between the catalog, game details, and compatibility views is handled in the browser. Preferences such as theme, layout, and favorites are stored locally in the browser.

## Data sources and attribution

- **Google Play Device Catalog** — used as a source for Android device information. The imported dataset is processed and deduplicated. [Google Play supported devices](https://support.google.com/googleplay/android-developer/answer/9859371).
- **LaunchBox Games Database** — used as a reference for game metadata and artwork. [LaunchBox Games Database](https://gamesdb.launchbox-app.com/).

These sources are attribution references, not blanket licenses to reproduce their databases or media. NAPL has not identified an open redistribution license covering the imported device data or LaunchBox artwork. Game titles, artwork, trademarks, and other third-party materials remain subject to their respective owners' rights and terms. NAPL is an independent project and is not affiliated with Google, LaunchBox, game publishers, developers, or device manufacturers.

## Technology

- HTML, CSS, and JavaScript for the website.
- Supabase Edge Functions and PostgreSQL for ratings, compatibility reports, and community operations.
- Cloudflare Pages for publishing the catalog snapshot, with Cloudflare Workers for supporting services.
- GitHub Pages for hosting the website.

## AI disclosure

AI tools were used to assist with parts of the project's development, including implementation, debugging, research, and documentation. The project is maintained and reviewed by its human maintainer.

## License and copyright

NAPL does not currently publish an open-source license for its original code. No license is legally required just to publish or operate the project: copyright protection applies automatically to original software. Without an explicit license, however, visitors are not granted general permission to reuse, modify, or redistribute the project's original code.

This applies only to material owned by the project maintainer. Third-party code, libraries, datasets, game information, artwork, logos, and trademarks are governed by their respective owners' rights and terms. A license added to NAPL's code would not automatically grant rights to those materials.

If NAPL is intended to accept outside contributions or encourage reuse, a clear license should be selected and added. Any such license should explicitly cover only the original project code, with separate notices for third-party materials and datasets.

## Disclaimer

NAPL is an independent community project. Compatibility reports and performance ratings are submitted by users and reflect individual testing conditions; they do not guarantee the same results on other devices.

If you are a rights holder and have a concern about material displayed on NAPL, please contact the maintainer through the [GitHub repository](https://github.com/Fe2rr/Fe2rr.Github.io).

---

**NAPL — Native Android Port List**
