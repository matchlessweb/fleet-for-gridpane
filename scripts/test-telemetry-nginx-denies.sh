#!/bin/bash
# Runs the "nginx denies" part of telemetry-agent.sh against made-up `nginx -T`
# output and checks the JSON it would report. Nothing is sent anywhere: only the
# function between the markers is run. Run: bash scripts/test-telemetry-nginx-denies.sh
#
# Addresses are from the documentation ranges (192.0.2.0/24, 198.51.100.0/24,
# 203.0.113.0/24, 2001:db8::/32); site names are example.com-style.
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
AGENT="$HERE/telemetry-agent.sh"
T=$(mktemp -d) || exit 1
trap 'rm -rf "${T:?}"' EXIT
fail=0; ran=0

sed -n '/^# --- nginx denies: begin/,/^# --- nginx denies: end/p' "$AGENT" > "$T/fn.sh"
grep -q 'nginx_denies_json()' "$T/fn.sh" || { echo "FAIL: could not find nginx_denies_json in $AGENT"; exit 1; }

# check NAME EXPECTED-JSON <<< dump. Compared after a JSON round trip, so spacing does not matter.
check() {
    local name="$1" want="$2" got
    got=$(bash -c ". '$T/fn.sh'; nginx_denies_json")
    ran=$((ran + 1))
    if node -e 'const [g,w]=process.argv.slice(1);process.exit(JSON.stringify(JSON.parse(g))===JSON.stringify(JSON.parse(w))?0:1)' "$got" "$want" 2>/dev/null; then
        echo "  ok   $name"
    else
        echo "  FAIL $name: want $want got $got"; fail=1
    fi
}

check "nothing at all" '{}' < /dev/null

check "a site's own include, a server-wide include, and a site's server block" \
  '{"*":["198.51.100.7"],"blog.example.com":["192.0.2.10"],"shop.example.org":["203.0.113.5"]}' <<'D'
# configuration file /etc/nginx/nginx.conf:
http {
# configuration file /etc/nginx/extra.d/http-context.conf:
deny 198.51.100.7;
# configuration file /var/www/blog.example.com/nginx/blockip-main-context.conf:
deny 192.0.2.10;
# configuration file /etc/nginx/sites-enabled/shop.example.org:
server {
    deny 203.0.113.5;
}
D

check "deny all, a commented line and a unix socket are not addresses" '{}' <<'D'
# configuration file /etc/nginx/common/locations.conf:
location ~ /\.ht { deny all; }
# deny 192.0.2.99;
    #deny 192.0.2.98;
deny unix:;
D

check "a note after the address, tabs, CIDR and IPv6" \
  '{"*":["192.0.2.0/24","2001:db8::/32","2001:db8::1"]}' <<'D'
# configuration file /etc/nginx/extra.d/ip-blocks-main-context.conf:
deny 192.0.2.0/24;  # scanner
	deny	2001:db8::1;
deny 2001:db8::/32;
D

check "the same address twice in one place is listed once" '{"blog.example.com":["192.0.2.10"]}' <<'D'
# configuration file /var/www/blog.example.com/nginx/a-main-context.conf:
deny 192.0.2.10;
# configuration file /var/www/blog.example.com/nginx/b-main-context.conf:
deny 192.0.2.10;
D

check "one address in two places is listed in both" '{"*":["192.0.2.10"],"blog.example.com":["192.0.2.10"]}' <<'D'
# configuration file /etc/nginx/extra.d/http-context.conf:
deny 192.0.2.10;
# configuration file /var/www/blog.example.com/nginx/blockip-main-context.conf:
deny 192.0.2.10;
D

# The fallback reader, used when nginx -T fails: only *.conf files, so a backup
# beside a block file is never read as a block.
mkdir -p "$T/www/blog.example.com/nginx"
printf 'deny 192.0.2.10;\n' > "$T/www/blog.example.com/nginx/blockip-main-context.conf"
printf 'deny 192.0.2.11;\n' > "$T/www/blog.example.com/nginx/blockip-main-context.conf.bak-20261203"
# The fallback globs the real /var/www, so run it against the temp tree by rewriting the function's paths.
got=$(sed "s#/var/www/\*/nginx/\*.conf#$T/www/*/nginx/*.conf#" "$T/fn.sh" > "$T/fn2.sh"; bash -c ". '$T/fn2.sh'; nginx() { return 1; }; nginx_config_dump" | sed "s#$T/www#/var/www#" | bash -c ". '$T/fn.sh'; nginx_denies_json")
ran=$((ran + 1))
if [ "$got" = '{"blog.example.com":["192.0.2.10"]}' ]; then echo "  ok   fallback reads .conf files only, never a backup"; else echo "  FAIL fallback: got $got"; fail=1; fi

echo "nginx-denies: $ran checks, $([ $fail -eq 0 ] && echo 'all passed' || echo 'FAILED')"
exit $fail
