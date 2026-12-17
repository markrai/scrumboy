# Werkstatt

Try Scrumboy as a **hosted copy** on [Werkstatt](https://werkstatt.site/), without running Docker, a release binary, or a local build yourself.

Werkstatt is an independent hosting product. It is **not** part of the Scrumboy application, and it is **not** operated by Scrumboy’s maintainers. This page only explains how that hosted path relates to Scrumboy.

## What you get

- Your own Scrumboy instance at a Werkstatt URL, with your own data
- Hosting, backups, and updates handled by Werkstatt
- Optional AI-assisted customization of *your* copy (“make it yours”): describe a change in plain words, try it on your data, then keep or undo it

Trial and pricing are set by Werkstatt (currently free for 48 hours, then paid). Confirm current terms on their site.

## Scrumboy vs Werkstatt

| | Scrumboy | Werkstatt |
|---|---|---|
| What it is | The open-source project-management app in this repository | A third-party host that runs open-source apps for you |
| Who runs the server | You (Docker, binary, or `go run`) | Werkstatt |
| Customization | Fork, configure, or contribute upstream | Ask for changes in plain words on *your* hosted copy |
| Source of truth for product behavior | This repository and [README](../README.md) | [werkstatt.site](https://werkstatt.site/) |

Self-hosting remains the primary path documented in this repo: [Docker](docker.md), [install from releases](install-from-releases.md), or build/run from source in the [README Quick Start](../README.md#quick-start).

## Start a hosted copy

Use the Scrumboy entry on Werkstatt (same destination as the README button):

[Open Scrumboy on Werkstatt](https://scrumboy.werkstatt.site/?ref=scrumboy&utm_source=github&utm_medium=docs)

When you host through that link, Werkstatt shares part of its revenue with Scrumboy’s creator.

## What this page is not

- Not a Scrumboy feature, API, or integration reference
- Not a substitute for Werkstatt’s own product documentation and terms
