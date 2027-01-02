# Failed reviews in March

| Date | Branch | What the reviewer found |
|---|---|---|
| 2 March | feat/invoices | billing/export.py reads `cust_id`, which this branch renamed to `customer_id`: the export stops with a KeyError. |
| 3 March | feat/invoices | The invoice page has a typo in its title. |
| 5 March | fix/refund | Refunding the same order twice pays it out twice. |
| 7 March | feat/profile | The mail job still reads `mail`, renamed to `email` here: no welcome mail is sent. |
| 9 March | docs/setup | The setup page names a script that was removed in January. |
| 11 March | feat/stock | The nightly report reads `qty`; the branch renamed it to `quantity`. The report shows zero for each item. |
| 12 March | feat/search | Search with an empty text answers with an error page. |
| 15 March | feat/tax | The tax rate for books is wrong: 7, should be 5. |
| 18 March | feat/shipping | warehouse/label.py uses the old name `addr`, now `address`: labels print with no address. |
| 21 March | fix/login | A second login within a second opens two sessions. |
| 23 March | feat/coupons | The old app endpoint still reads `code`; it is `coupon_code` now: coupons are ignored there. |
| 26 March | feat/export-csv | The CSV has its columns in another order than the page. |
| 29 March | feat/roles | The audit log reads `role_name`, renamed to `role`: its rows have an empty role. |
