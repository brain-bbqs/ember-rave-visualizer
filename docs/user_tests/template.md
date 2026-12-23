# User test checklist

|            |         |
| ---------- | ------- |
| **Tester** | <enter> |
| **Date**   | <enter> |

Run this checklist on the deployed site and record any failures under **Extra notes**.

## Loading electrode coordinates

- [ ] Dropping a valid electrode CSV or TSV loads its contacts into the MNI152 viewer
- [ ] Browsing for the same table produces the same result
- [ ] A non-table file, multiple files, and a table missing required columns each show a useful refusal
- [ ] A public raw table URL loads successfully
- [ ] A GitHub `/blob/` table URL is converted and loads successfully
- [ ] Reset clears the viewer and returns the loader to its idle state

## RAVE viewer

- [ ] The MNI152 template appears without using the old RAVE drag-and-drop control
- [ ] Rotation, zoom, slice panels, and RAVE display controls work
- [ ] Electrode labels and positions match the loaded table, and contacts without display data are red rather than gray
- [ ] Clicking an electrode moves all three MRI slice crosshairs to it and displays the same `wmparc` region under each slice
- [ ] Loading a second table replaces the first file's contacts

## Cross-cutting

- [ ] The app is usable in light and dark themes, and the viewer background follows the selected theme
- [ ] Phone, tablet, and desktop widths do not produce page-level horizontal overflow
- [ ] Reloading does not leave stale electrode data or other local state
- [ ] The browser console has no unexpected errors
- [ ] Footer links work, and What's New opens with version 0.1.0

## Extra notes
