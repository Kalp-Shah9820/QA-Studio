# samples/

Five work items for the fictional Nimbus Home Services demo site. Each one is a BRD (`<id>.brd.docx`) and a
test-case sheet (`<id>.testcases.xlsx`).

| Item | Page | TCs | Layout notes |
| --- | --- | --- | --- |
| `NHS-001_contact-us` | `/contact` | 20 | Requirements table, AC list, field table |
| `NHS-002_service-enquiry` | `/service-enquiry` | 28 | Requirements list, AC as a Given/When/Then table, conditional fields, Data Events sheet |
| `NHS-003_booking-multistep` | `/booking` | 20 | Requirements table, AC list, 3-step field table, one rule the site does not implement |
| `NHS-004_events-page` | `/events` | 18 | Requirements list, AC as a text table, component table; sheet with different column names, header on row 1 |
| `NHS-005_video-banner` | `/video-banner` | 16 | Requirements table, AC as a text table, component table, media and keyboard test cases |

Some BRD error messages deliberately differ from the live site, and every sheet includes test cases that need
a person (CRM, SMS, Figma, CMS). Both are on purpose.

Do not edit these files by hand. Change `packages/engine/samples/data/*.ts` and run `npm run samples`;
the output is reproducible byte for byte, and `npm test` fails if the committed files drift from the
generator.
