# NAPL — Native Android Port List

**Discover, explore, and compare native game ports available on Android.**

NAPL is a community-driven catalog of native Android game ports. It brings together port details, platform and category information, community ratings, and device compatibility reports to help users find games and understand how they may run on different hardware.

## Features

- Browse and search native Android game ports.
- Explore games by platform, category, and other filters.
- View port details, community ratings, and related projects.
- Save favorite games and follow their updates.
- Search Android devices and SoCs for community-submitted compatibility reports.
- Compare reported performance and playability across devices.

## How it works

NAPL combines a curated game-port catalog with community-provided information. Compatibility reports are associated with Android devices or chipsets and include the tested port version, input methods, and reported performance. Results are intended as practical references: actual behavior can vary with the device, Android version, drivers, port build, and settings.

The website is delivered as a static application. Catalog data is prepared for deployment, while backend services support community and compatibility features.

## Data sources and attribution

- **Google Play Device Catalog** — source for the Android device database. The imported dataset was processed and deduplicated. [Google Play supported devices](https://support.google.com/googleplay/android-developer/answer/9859371).
- **LaunchBox Games Database** — reference for game metadata and associated artwork. [LaunchBox Games Database](https://gamesdb.launchbox-app.com/).

Game titles, artwork, trademarks, and other third-party materials remain the property of their respective owners. NAPL is not affiliated with Google, LaunchBox, game publishers, developers, or device manufacturers.

## Technology

- HTML, CSS, and JavaScript for the website.
- Supabase for database and backend services.
- Cloudflare Workers for supporting API functionality.
- GitHub Pages for website hosting.

## License

No project-wide license is currently identified in this repository. Until a license is added, the project's original code should not be assumed to be open for reuse or redistribution. Third-party libraries, datasets, and media remain subject to their own licenses and terms.

## Disclaimer

NAPL is an independent community project. Compatibility reports and performance ratings are submitted by users and reflect individual testing conditions; they do not guarantee the same results on other devices.

If you are a rights holder and have a concern about material displayed on NAPL, please contact the maintainer through the [GitHub repository](https://github.com/Fe2rr/Fe2rr.Github.io).

---

**NAPL — Native Android Port List**
