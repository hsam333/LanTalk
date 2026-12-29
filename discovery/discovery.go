// Package discovery advertises only this application on directly connected IPv4 LANs.
// Replies are untrusted hints. Their source IP is authoritative only for display.
package discovery

import (
	"crypto/rand"
	"encoding/json"
	"net"
	"sort"
	"strconv"
	"strings"
	"time"
)

const Port = 38443

type Server struct{ Name, Address string }
type packet struct {
	Protocol, Nonce, Name string
	Port                  int
}

const protocol = "local-messenger/1"

func networks() []*net.IPNet {
	var list []*net.IPNet
	ifaces, _ := net.Interfaces()
	for _, i := range ifaces {
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 || i.Flags&net.FlagBroadcast == 0 {
			continue
		}
		addrs, _ := i.Addrs()
		for _, a := range addrs {
			n, ok := a.(*net.IPNet)
			if !ok || n.IP.To4() == nil || !(n.IP.IsGlobalUnicast() || n.IP.IsLinkLocalUnicast()) {
				continue
			}
			if ones, bits := n.Mask.Size(); bits == 32 && ones > 0 && ones < 31 {
				list = append(list, n)
			}
		}
	}
	return list
}
func nearby(ip net.IP, nets []*net.IPNet) bool {
	if ip.IsLoopback() {
		return true
	}
	if ip.To4() == nil || !(ip.IsGlobalUnicast() || ip.IsLinkLocalUnicast()) {
		return false
	}
	for _, n := range nets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}
func Start(enabled bool, listen string, name string) (*net.UDPConn, error) {
	if !enabled {
		return nil, nil
	}
	h, p, e := net.SplitHostPort(listen)
	if e != nil {
		return nil, e
	}
	port, e := strconv.Atoi(p)
	if e != nil {
		return nil, e
	}
	ip := net.ParseIP(h)
	if h == "localhost" || ip.IsLoopback() {
		ip = net.IPv4(127, 0, 0, 1)
	}
	if h != "" && ip == nil {
		return nil, &net.AddrError{Err: "검색은 IP 주소만 지원합니다", Addr: h}
	}
	return serve(&net.UDPAddr{IP: ip, Port: Port}, port, name)
}
func serve(addr *net.UDPAddr, port int, name string) (*net.UDPConn, error) {
	c, e := net.ListenUDP("udp4", addr)
	if e != nil {
		return nil, e
	}
	go func() {
		var buf [512]byte
		var nets []*net.IPNet
		var refresh time.Time
		for {
			n, peer, e := c.ReadFromUDP(buf[:])
			if e != nil {
				return
			}
			if n == len(buf) {
				continue
			}
			var q packet
			if json.Unmarshal(buf[:n], &q) != nil || q.Protocol != protocol || len(q.Nonce) != 26 || q.Port != 0 {
				continue
			}
			if !peer.IP.IsLoopback() && time.Now().After(refresh) {
				nets = networks()
				refresh = time.Now().Add(time.Second)
			}
			if !nearby(peer.IP, nets) {
				continue
			}
			q.Name = name
			q.Port = port
			reply, _ := json.Marshal(q)
			c.WriteToUDP(reply, peer)
		}
	}()
	return c, nil
}
func Search() []Server {
	targets := []*net.UDPAddr{{IP: net.IPv4(127, 0, 0, 1), Port: Port}}
	nets := networks()
	for _, n := range nets {
		ip := append(net.IP(nil), n.IP.To4()...)
		for i := range ip {
			ip[i] |= ^n.Mask[i]
		}
		targets = append(targets, &net.UDPAddr{IP: ip, Port: Port})
	}
	return search(targets, nets, 1300*time.Millisecond)
}
func search(targets []*net.UDPAddr, nets []*net.IPNet, wait time.Duration) []Server {
	list := []Server{}
	c, e := net.ListenUDP("udp4", nil)
	if e != nil {
		return list
	}
	defer c.Close()
	nonce := rand.Text()
	req, _ := json.Marshal(packet{Protocol: protocol, Nonce: nonce})
	for _, target := range targets {
		c.WriteToUDP(req, target)
	}
	c.SetReadDeadline(time.Now().Add(wait))
	seen := map[string]bool{}
	var buf [512]byte
	for len(list) < 64 {
		n, peer, e := c.ReadFromUDP(buf[:])
		if e != nil {
			break
		}
		var rep packet
		if peer.Port != targets[0].Port || !nearby(peer.IP, nets) || json.Unmarshal(buf[:n], &rep) != nil || rep.Nonce != nonce || rep.Protocol != protocol || rep.Port < 1 || rep.Port > 65535 || len(rep.Name) > 96 {
			continue
		}
		address := "https://" + net.JoinHostPort(peer.IP.String(), strconv.Itoa(rep.Port))
		if !seen[address] {
			seen[address] = true
			list = append(list, Server{strings.TrimSpace(rep.Name), address})
		}
	}
	sort.Slice(list, func(i, j int) bool { return list[i].Address < list[j].Address })
	return list
}
