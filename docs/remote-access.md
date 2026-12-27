# Open Othrys from your phone

Othrys listens only on `127.0.0.1` and refuses a request whose `Host` or `Origin` is not this computer, so a website open in your browser cannot reach it through a DNS name it controls. `127.0.0.1`, `localhost` and any `*.localhost` name, such as a portless URL, are always allowed. To open Othrys from your phone or another computer, put it behind [Tailscale Serve](https://tailscale.com/kb/1312/serve) and add the computer's Tailscale name to the allowed host names.

Anyone who can reach that name gets in without a password: the page carries the local token, as it does on this computer. Tailscale Serve answers only devices on your tailnet. Limit who can reach the computer with your tailnet's access controls, and never use `tailscale funnel`, which publishes the port to the internet.

## Set it up

Open Settings › Access. **Remote access** shows the address that opens Othrys on your other devices, or what is missing, with **Set up** when Othrys can do the rest. You can also ask any Titan for your Othrys link, or run `othrys setup remote --fix`.

Othrys then does two things: it runs `tailscale serve --bg <port>` when nothing answers at the root of port 443, and adds this computer's Tailscale name to the allowed host names. A route that already leads to Othrys, other routes and other host names stay as they are. It never uses Funnel. When Funnel is on, when another program holds the address or when Tailscale cannot be read, it changes nothing and says so.

What only you can do:

- Install Tailscale on this computer and sign in.
- Turn on MagicDNS and HTTPS Certificates in the [Tailscale admin console](https://login.tailscale.com/admin/dns). Tailscale's certificate puts your computer's name, `<computer>.<tailnet>.ts.net`, in the public Certificate Transparency logs, so give the computer a name you are happy to publish before you turn this on.
- Turn on Serve for the tailnet when Tailscale asks for it; Settings and the command give you its link.

On the phone, connect the Tailscale app and open the address. The phone resolves the name through MagicDNS, which the Tailscale app uses by default.

`othrys setup remote` only reads and answers with the name, the route on port 443, whether Funnel is on, whether Othrys allows the name, and what is wrong under `problem`. It gives a `link` only when Funnel is off, the HTTPS root leads to this Othrys and the name is allowed. With Othrys running, `othrys setup check` reports a `remote-access` issue if something needs attention. It skips this check when Tailscale is absent.

## Set it up by hand

1. Run `tailscale serve --bg 4747`, with the port Othrys listens on. It serves `https://<computer>.<tailnet>.ts.net/` to your tailnet and passes each request to `http://127.0.0.1:4747`, keeping the name as its `Host`. `tailscale serve status` shows it.
2. Add the name in Settings › Access › Allowed host names. The name is allowed as `Host` and as the `Origin` `https://<computer>.<tailnet>.ts.net`; an empty list allows only this computer.

Use the second step alone for another way in, such as your own reverse proxy.

Browsers that accept Brotli download compressed scripts, styles and fonts. Browsers can reuse cached content-hashed files for up to a year and files with stable names, such as the manifest and icons, for up to a day. They fetch the page HTML on each open so it can pick up a new build.

## Install it as an app

Othrys ships a web app manifest, so Chrome and Edge offer to install it from an HTTPS address. On Android, open the address in Chrome and choose Install app (or Add to Home screen, then Install) from the menu. On a desktop, choose the install icon at the end of the address bar. The app opens your default Titan in its own window.

## Turn it off

Run `tailscale serve --https=443 off` on the computer and remove the name from Allowed host names.
