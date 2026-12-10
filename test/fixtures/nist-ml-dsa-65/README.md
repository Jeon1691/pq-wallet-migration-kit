# NIST ACVP ML-DSA-65 verification fixtures

Source: [NIST ACVP-Server, ML-DSA-sigVer-FIPS204 at c719d09](https://github.com/usnistgov/ACVP-Server/tree/c719d09ba78c58c8a2083f0967c23fafb2e088bc/gen-val/json-files/ML-DSA-sigVer-FIPS204).

On 2026-12-10, extracted the complete group 3 (ML-DSA-65, external interface,
pure mode) from the files below, and joined the expected boolean to each
case by its case ID. Case bytes and expectations are unchanged. The result
contains only public verification inputs, and is not included in the npm
tarball. The original notice is reproduced in [NIST-NOTICE.txt](NIST-NOTICE.txt).

| Original file | SHA-256 |
| --- | --- |
| prompt.json | c079f98addbde09bb8a577fa37683fa592a32e82ea116f1de21c91eda8c8c9bb |
| expectedResults.json | 09404115e6ae01df4d7da39d26923f5e7d0f4f4aa8337968e06151ec322e4013 |

These sample vector results do not constitute ACVP or FIPS validation.
