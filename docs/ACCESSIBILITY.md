# Accessibility Statement

FORGE aims to make its documentation and web interface usable by people with different access needs. Accessibility is an ongoing engineering requirement, not a one-time certification claim.

## Current expectations

- Semantic HTML landmarks, headings, labels and link text.
- Keyboard-accessible navigation and visible focus indicators.
- Responsive layouts that work at narrow viewport widths and browser zoom.
- Sufficient contrast for primary text and meaningful interface states.
- Animation that respects the operating system's `prefers-reduced-motion` setting.
- Decorative canvas effects that do not carry information and are hidden from assistive technology.
- No essential action that depends only on hover, colour or motion.

## Supported environments

The website targets current evergreen desktop and mobile browsers. The CLI targets Node.js 20.11 and later on supported Node platforms. Assistive-technology combinations are not yet comprehensively certified; compatibility reports are welcome.

## Known limitations

FORGE is early development. Some visual effects, terminal examples and experimental layouts may not yet have been tested with every screen reader, browser zoom setting or high-contrast mode. Report a reproducible barrier so it can be prioritised.

## Report an accessibility issue

Open an issue with the affected page or command, browser/OS and assistive technology (when relevant), steps to reproduce, expected behaviour and actual behaviour. Avoid including personal or sensitive information. For a security vulnerability, use the private process in [SECURITY.md](SECURITY.md).
