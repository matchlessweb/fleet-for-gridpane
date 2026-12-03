"use client";

import { useMemo, useState } from "react";
import { Globe, Server as ServerIcon } from "lucide-react";
import { Input, Modal } from "@/components/ui";
import { IpBlockManager } from "@/components/security/ip-block-manager";
import { useFail2Ban, useNow } from "@/components/security/fail2ban-status";
import { useHostProxy } from "@/components/cloudflare/proxy-status";
import { siteStatus } from "@/lib/fail2ban";
import { fail2BanRow } from "@/lib/detail-tabs";
import { tie } from "@/lib/utils";
export { BLOCK_AN_IP_EVENT } from "@/components/security/firewall-sections";

export type BlockServer = { id: number; label: string };
export type BlockSite = { id: number; url: string; serverId: number | null };

type Target = { kind: "site"; site: BlockSite } | { kind: "server"; server: BlockServer };


/**
 * "Block an IP" from the Firewall page: a block always belongs to one site or one
 * server (the layer that works depends on which), so this asks where first, then
 * opens the same generator the site and server pages use.
 */
export function BlockAnIp({
  open,
  onClose,
  servers,
  sites,
  onRecorded,
}: {
  open: boolean;
  onClose: () => void;
  servers: BlockServer[];
  sites: BlockSite[];
  onRecorded?: () => void;
}) {
  const [target, setTarget] = useState<Target | null>(null);
  const [query, setQuery] = useState("");

  const close = () => {
    setTarget(null);
    setQuery("");
    onClose();
    onRecorded?.();
  };

  const label = (id: number | null) => servers.find((s) => s.id === id)?.label ?? (id ? `node ${id}` : "no server");
  const q = query.trim().toLowerCase();
  const siteHits = useMemo(
    () =>
      sites
        .filter((s) => s.serverId !== null)
        .filter((s) => !q || s.url.toLowerCase().includes(q) || label(s.serverId).toLowerCase().includes(q))
        .sort((a, b) => a.url.localeCompare(b.url)),
    // label reads servers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sites, servers, q],
  );
  const serverHits = useMemo(
    () => servers.filter((s) => !q || s.label.toLowerCase().includes(q)).sort((a, b) => a.label.localeCompare(b.label)),
    [servers, q],
  );

  if (target?.kind === "server") {
    return (
      <IpBlockManager
        open={open}
        onClose={close}
        scope="server"
        serverId={target.server.id}
        serverLabel={target.server.label}
      />
    );
  }
  if (target?.kind === "site") {
    return <SiteBlock open={open} onClose={close} site={target.site} serverLabel={label(target.site.serverId)} />;
  }

  const row = "flex w-full min-w-0 items-center gap-2.5 border-b border-border py-2.5 text-left transition-colors duration-150 hover:text-primary focus-visible:text-primary focus-visible:outline-none";

  return (
    <Modal open={open} onClose={close} title="Block an IP address" className="max-w-xl">
      <div data-block-target className="flex flex-col gap-4">
        <p className="text-pretty text-[12.5px] leading-relaxed text-muted-foreground">
          {tie(
            "A block belongs to one site or one server. A site behind Cloudflare is blocked at Cloudflare or with an nginx deny; a whole server, with UFW. Pick one and the next screen writes the commands.",
          )}
        </p>
        <label className="sr-only" htmlFor="block-target-search">
          Find a site or server
        </label>
        <Input
          id="block-target-search"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a site or server"
        />
        <div className="flex max-h-[min(52vh,420px)] flex-col gap-4 overflow-y-auto overscroll-contain">
          <section>
            <h3 className="eyebrow pb-1 text-faint">{`Sites · ${siteHits.length}`}</h3>
            {siteHits.length === 0 ? (
              <p className="py-2 text-[12.5px] text-muted-foreground">No site matches.</p>
            ) : (
              <ul>
                {siteHits.map((s) => (
                  <li key={s.id}>
                    <button type="button" className={row} onClick={() => setTarget({ kind: "site", site: s })}>
                      <Globe size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{s.url}</span>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{label(s.serverId)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <h3 className="eyebrow pb-1 text-faint">{`Whole servers · ${serverHits.length}`}</h3>
            {serverHits.length === 0 ? (
              <p className="py-2 text-[12.5px] text-muted-foreground">No server matches.</p>
            ) : (
              <ul>
                {serverHits.map((s) => (
                  <li key={s.id}>
                    <button type="button" className={row} onClick={() => setTarget({ kind: "server", server: s })}>
                      <ServerIcon size={14} strokeWidth={1.75} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{s.label}</span>
                      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">every site</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </Modal>
  );
}

/** A site's block generator, with what its own page would pass: proxied or not, and its jails' zone. */
function SiteBlock({
  open,
  onClose,
  site,
  serverLabel,
}: {
  open: boolean;
  onClose: () => void;
  site: BlockSite;
  serverLabel: string;
}) {
  const proxy = useHostProxy(site.url);
  const fail2ban = useFail2Ban(site.serverId ?? undefined);
  const now = useNow();
  const zone =
    fail2ban.status === "ready" ? siteStatus(fail2BanRow(fail2ban.sites, site.url), fail2ban.server, fail2ban.zones, now).zone : null;
  return (
    <IpBlockManager
      open={open}
      onClose={onClose}
      scope="site"
      siteId={site.id}
      siteUrl={site.url}
      serverId={site.serverId ?? undefined}
      serverLabel={serverLabel}
      isProxied={proxy?.state === "proxied"}
      zone={zone}
    />
  );
}
