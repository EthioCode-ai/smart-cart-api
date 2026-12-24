# US packaged food screening | December 2026
Use screening.sqlite or import the six UTF-8 CSV tables. Keep item_id and barcode as text. Join products to matches by item_id and matches.additive_id to additives.id. Store-specific prices and aisles remain separate. Blank counts mean no ingredient text. Zero means no dictionary match in available text. The 333-image task is separate from text availability.

## Interpreting a match
This is a selected, expandable watchlist. No universal list classifies every use as healthy or unhealthy. A hit identifies label wording for review. Dose, total diet, individual susceptibility and permitted uses matter. Do not sum hits into a health score. The dictionary does not detect contaminants, hidden processing aids or undeclared ingredients. For sodium, added sugars and saturated fat use Nutrition Facts per serving separately.

* regulatory and transition prompt a check of the current package, date and US rules.
* assessment and policy record agency reviews and phase-out initiatives. Neither establishes individual harm.
* pku, sensitivity, renal_context and tolerance apply to specific needs. This tool cannot establish allergy safety.
* curing and context need food type, co-ingredients or exposure data.
* inventory is neutral. Exclude from health alerts. The role is a possible function. E numbers are search aliases only. Sources cover screening rationale or general ingredient types. Check exact uses against FDA regulations. Review the source list periodically.

## Evidence workflow
The Walmart trial uses prior_ingredients only. All hits are provisional. Verify OCR against the package including nested ingredients, negations, alternative oils, ambiguous acronyms, lake colors and separate declarations. Recheck damaged text. Store the original panel, file hash, item ID, variant, capture date, exact quote, reviewer and decision. Deduplicate identical photos by SHA-256 and retain links to all panel roles. Keep changed formulations separately.

Pass ingredient text to screen.py screen() and a list of isolated complete product-level claims as statements. Never pass a single ingredient's certification as a product claim. Manually inspect every panel for USDA symbols, disclosure links, SMS and phone directions. Use verified_symbol for a reviewed BE or derived symbol. Set be_link_pending only for an unresolved disclosure link. Save all signals alongside status. Check conflicting evidence manually. A generic QR code alone is insufficient.

* be_disclosed records an explicit bioengineered declaration. derived_disclosed records a separate sourcing statement where modified genetic material is not detectable under USDA rules. gmo_claim records other positive wording.
* non_gmo_claim is a maker claim. verification_mark records a claimed independent seal. Check its current certification separately. organic_mark records USDA organic production rules. Neither seal guarantees absolute zero traces.
* source_clues lists possible sources only. Check variety restrictions in usda_foods. Highly refined ingredients may lack detectable modified genetic material. No disclosure, no source clue, generic sugar or modified starch leaves status unknown. GMO status carries no health penalty.
* link_pending and review_conflict require follow-up. Unknown includes all unreviewed packages. Do not convert unknown to false.

Run python screen.py for built-in tests. The CSV dictionaries are editable. Terms are pipe-separated. Matching is English, punctuation-insensitive and conservative. Inspect unmatched wording manually. No existing imports were changed.
