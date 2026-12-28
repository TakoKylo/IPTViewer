package app.iptviewer.tv.adblock

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RulesTest {
    private fun rules(vararg lines: String) = Rules(listOf(lines.asSequence()))
    private fun Rules.blocks(url: String, on: String = "site.com", kinds: Int = Kind.SCRIPT) = check(url, Page(on), kinds) != null

    @Test fun `a domain, with everything below it`() {
        val r = rules("||ads.com^")
        for (url in listOf("https://ads.com/x.js", "https://a.b.ads.com/", "http://ads.com:8080/x", "https://ADS.com?x", "https://ads.com")) assertTrue(url, r.blocks(url))
        for (url in listOf("https://bads.com/x.js", "https://ads.com.au/x.js", "https://site.com/ads.com/")) assertFalse(url, r.blocks(url))
    }

    @Test fun `parts of addresses`() {
        assertTrue(rules("/banner/*/ad_").blocks("https://x.com/banner/2/ad_1.js"))
        assertFalse(rules("/banner/*/ad_").blocks("https://x.com/ad_/banner/2/"))
        assertTrue(rules("|https://cdn.").blocks("https://cdn.x.com/a.js"))
        assertFalse(rules("|https://cdn.").blocks("https://x.com/?u=https://cdn."))
        assertTrue(rules("/ad.js|").blocks("https://x.com/ad.js"))
        assertFalse(rules("/ad.js|").blocks("https://x.com/ad.js?1"))
        assertTrue(rules("||x.com/*.php?ad=").blocks("https://x.com/a/b.php?AD=1"))
        assertFalse(rules("/AdBox/\$match-case").blocks("https://x.com/adbox/1.js"))
        assertTrue(rules("/ad[0-9]+\\.js/").blocks("https://x.com/ad12.js"))
    }

    @Test fun `exceptions, and what beats them`() {
        assertFalse(rules("||ads.com^", "@@||ads.com/ok.js").blocks("https://ads.com/ok.js"))
        assertTrue(rules("||ads.com^", "@@||ads.com/ok.js").blocks("https://ads.com/no.js"))
        assertTrue(rules("||ads.com^\$important", "@@||ads.com^").blocks("https://ads.com/ok.js"))
        assertFalse("taken back by another list", rules("||ads.com^", "||ads.com^\$badfilter").blocks("https://ads.com/x.js"))
        assertTrue(Rules(listOf(sequenceOf("@@||shop.com^\$document"))).offFor("https://shop.com/", Page("shop.com")))
    }

    @Test fun `only for some sites, or some kinds of requests`() {
        val site = rules("||ads.com^\$domain=news.com|~sport.news.com")
        assertTrue(site.blocks("https://ads.com/x.js", on = "www.news.com"))
        assertFalse(site.blocks("https://ads.com/x.js", on = "sport.news.com"))
        assertFalse(site.blocks("https://ads.com/x.js", on = "other.com"))
        val google = rules("/gen_204\$domain=google.*")
        assertTrue(google.blocks("https://x.com/gen_204", on = "www.google.co.uk"))
        assertFalse(google.blocks("https://x.com/gen_204", on = "notgoogle.com"))
        val third = rules("/track.\$third-party")
        assertTrue(third.blocks("https://t.com/track.js"))
        assertFalse(third.blocks("https://cdn.site.com/track.js"))
        assertFalse("bbc.co.uk and x.co.uk are not one site", rules("/track.\$~third-party").blocks("https://x.co.uk/track.js", on = "bbc.co.uk"))
        val image = rules("||pics.com^\$image")
        assertTrue(image.blocks("https://pics.com/a.png", kinds = Kind.IMAGE))
        assertFalse(image.blocks("https://pics.com/a.js", kinds = Kind.SCRIPT))
        assertFalse(rules("||pics.com^\$~image").blocks("https://pics.com/a.png", kinds = Kind.IMAGE))
    }

    @Test fun `a filter for every address needs to be sure what the request is`() {
        val r = rules("*\$ping,third-party")
        assertTrue(r.blocks("https://t.com/x", kinds = Kind.PING))
        assertFalse(r.blocks("https://t.com/x", kinds = Kind.PING or Kind.XHR))
        assertFalse(rules("*").blocks("https://t.com/x"))
    }

    @Test fun `parts for other ad blockers, and lists of hosts`() {
        val r = rules("! comment", "[Adblock Plus 2.0]", "!#if env_firefox", "||firefox.com^", "!#else", "||chromium.com^", "!#endif", "0.0.0.0 host.com", "127.0.0.1 localhost", "||odd.com^\$removeparam=x")
        assertFalse(r.blocks("https://firefox.com/"))
        assertTrue(r.blocks("https://chromium.com/"))
        assertTrue(r.blocks("https://host.com/"))
        assertFalse("something this can't do is left out", r.blocks("https://odd.com/?x=1"))
    }

    @Test fun `harmless answers instead of nothing`() {
        assertEquals(Stub.SCRIPT, rules("||ads.com/a.js\$script,redirect=noopjs").check("https://ads.com/a.js", Page("x.com"), Kind.SCRIPT))
        assertEquals(Stub.IMAGE, rules("||ads.com^", "||ads.com^\$image,redirect-rule=1x1.gif").check("https://ads.com/a", Page("x.com"), Kind.IMAGE))
        assertEquals("alone it blocks nothing", null, rules("||ads.com^\$image,redirect-rule=1x1.gif").check("https://ads.com/a", Page("x.com"), Kind.IMAGE))
        assertEquals(Stub.NOTHING, rules("||ads.com^").check("https://ads.com/a", Page("x.com"), Kind.IMAGE))
    }

    @Test fun `what to hide`() {
        val r = rules("##.ad", "##div.sponsored > a", "##[id^=\"ad_\"]", "news.com##.promo", "shop.com#@#.ad", "~blog.com##.box", "x.com##.a:has-text(Ad)", "@@||clean.com^\$generichide", "clean.com##.own")
        fun hidden(host: String, known: List<String>? = null) = r.hidden("https://$host/", Page(host), known).toSet()
        assertEquals(setOf("[id^=\"ad_\"]"), hidden("a.com"))
        assertEquals(setOf("[id^=\"ad_\"]", ".promo"), hidden("www.news.com"))
        assertEquals(setOf(".ad", "div.sponsored > a"), hidden("a.com", listOf(".ad", ".sponsored", ".other")))
        assertEquals(emptySet<String>(), hidden("shop.com", listOf(".ad")))
        assertEquals("only what is meant for the site", setOf(".own"), hidden("clean.com"))
        assertEquals(emptySet<String>(), hidden("clean.com", listOf(".ad")))
        assertEquals("selectors browsers don't know", setOf("[id^=\"ad_\"]"), hidden("x.com"))
    }

    @Test fun `what a request probably is`() {
        assertEquals(Kind.IMAGE, Kind.guess("GET", "image/avif,image/webp,*/*;q=0.8", "x"))
        assertEquals(Kind.FRAME, Kind.guess("GET", "text/html,application/xhtml+xml", ""))
        assertEquals(Kind.SCRIPT, Kind.guess("GET", "*/*", "a.min.JS"))
        assertTrue(Kind.guess("POST", "*/*", "collect") and Kind.PING != 0)
        assertEquals(0, Kind.guess("GET", "*/*", "collect") and Kind.PING)
    }
}
