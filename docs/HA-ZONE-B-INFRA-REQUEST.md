# SLMS HA pilot — request to Infra

Application: SLMS Sustainability Portal. Goal: isolated pilot on Zone B, then an ALB test hostname (no production traffic, no production data changes).

Please confirm or provide each item. Items marked (must) block the pilot.

| # | Item | Needed for | Answer |
|---|------|-----------|--------|
| 1 | Zone B FE node and BE node host names (must) | deploy | |
| 2 | Confirm Zone B nodes are clean: no containers, no crontab entries copied from Zone A (must) | pilot isolation | |
| 3 | Free host ports: 1 for FE, 2 for BE (`ss -ltn` checked) (must) | compose | |
| 4 | Docker /24 per tier, outside 172.16.0.0/12 and the office ranges, registered on your side (must) | compose subnet | |
| 5 | Internet access from Zone B (SNAT entry for the vSwitch) (must) | image build, git | |
| 6 | Staging RDS: empty database `slms_pilot`, user, hostname, TLS on (must) | pilot DB | |
| 7 | Synology route from Zone B, and a **pilot-only** folder mounted at the same path on every BE (must) | uploads | |
| 8 | ALB internal listener for FE to BE: DNS name and port, target group with both BE ports, health `GET /api/v1/health/ready` (must) | FE proxy | |
| 9 | ALB test hostname and listener rule on HTTP:80; server group `slms-web` with both FE servers, `HEAD /health` | ALB test | |
| 10 | Health and timing settings: interval 2 s, timeout 2 s, thresholds 2, drain 30 s, no session persistence; request timeout 120 s, idle timeout 75 s | ALB test | |
| 11 | WAF/ALB source ranges to trust for the client IP (for `TRUST_PROXY`), as address ranges not hop counts (must) | rate limiting | |
| 12 | Security groups: FE port from the ALB ranges only; BE ports from the ALB only | security | |
| 13 | Hub SSO stays off in the pilot (the Hub knows production redirect URLs only). Confirm that is acceptable | SSO | |

Notes for Infra:
- The pilot uses its own database, folder, mail catcher (Mailpit, no real e-mail), and secrets.
- No IP address is written into application settings; names only.
- The app ends no TLS; the ALB listener is HTTP:80 for the test hostname.
- After the pilot we release the ports, subnet, database and folder.
