package app.iptviewer.tv.adblock

/** What a request is for. A request can be marked with several of these when nobody can tell which one it is. */
object Kind {
    const val SCRIPT = 1
    const val IMAGE = 2
    const val STYLE = 4
    const val XHR = 8
    const val FRAME = 16
    const val FONT = 32
    const val MEDIA = 64
    const val PING = 128
    const val OBJECT = 256
    const val OTHER = 512
    const val ALL = 1023

    /** Android doesn't say what a request is for. What the page accepts and the file's name tell most. */
    fun guess(method: String, accept: String, file: String): Int {
        when {
            accept.startsWith("text/css") -> return STYLE
            accept.startsWith("image/") -> return IMAGE
            accept.startsWith("text/html") -> return FRAME
        }
        return when (file.substringAfterLast('.', "").lowercase()) {
            "js", "mjs" -> SCRIPT
            "css" -> STYLE
            "woff", "woff2", "ttf", "otf" -> FONT
            "mp4", "webm", "mp3", "m4a", "m4s", "ts", "m3u8", "mpd", "aac", "ogg" -> MEDIA or XHR
            "png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "ico" -> IMAGE or XHR
            "json" -> XHR
            "htm", "html" -> FRAME or XHR
            else -> if (method == "POST") XHR or PING or OTHER else SCRIPT or XHR or OTHER or MEDIA
        }
    }
}

/** Names are kept as numbers: much smaller than texts, and quicker to compare. */
internal fun hash(s: CharSequence, from: Int = 0, to: Int = s.length): Long {
    var h = -0x340d631b7bdddcdbL
    for (i in from until to) h = (h xor s[i].code.toLong()) * 0x100000001b3L
    return h
}

/** Hashes of "www.example.com", "example.com" and "com". */
internal fun domainsOf(host: String): LongArray {
    if (host.isEmpty()) return LongArray(0)
    val out = ArrayList<Long>(5)
    var at = 0
    while (at >= 0) {
        out += hash(host, at)
        at = host.indexOf('.', at).let { if (it < 0) -1 else it + 1 }
    }
    return out.toLongArray()
}

/** A page: the site that asks. Filters can be limited to some sites; "google.*" means all of Google's. */
class Page(val host: String) {
    internal val domains = domainsOf(host)
    private val anyCountry: LongArray by lazy {
        val labels = host.split('.')
        (1..2).filter { labels.size > it }.flatMap { end ->
            (0 until labels.size - end).map { hash(labels.subList(it, labels.size - end).joinToString(".", postfix = ".*")) }
        }.toLongArray()
    }

    internal fun isIn(list: LongArray, countries: Boolean) =
        domains.any { list.binarySearch(it) >= 0 } || (countries && anyCountry.any { list.binarySearch(it) >= 0 })

    /** The registered domain, more or less: enough to tell a site's own requests from others'. */
    private val site = siteOf(host)
    fun owns(other: String) = siteOf(other) == site

    companion object {
        internal fun siteOf(host: String): String {
            if (host.isEmpty() || host.last().isDigit()) return host
            val labels = host.split('.')
            if (labels.size <= 2) return host
            val country = labels.last().length == 2 && labels[labels.size - 2] in SECOND // "bbc.co.uk"
            return labels.takeLast(if (country) 3 else 2).joinToString(".")
        }

        private val SECOND = setOf("com", "net", "org", "gov", "edu", "ac", "co", "gob", "nom", "ltd", "plc", "or", "ne", "go", "gen", "web", "sch", "firm", "ind")
    }
}

/** What to answer instead of a blocked request: nothing, or something harmless a page needs to go on. */
enum class Stub { NOTHING, SCRIPT, TEXT, IMAGE, FRAME, STYLE, VIDEO, AUDIO }

/**
 * Filter lists in the syntax of Adblock Plus and uBlock Origin (EasyList and others): which requests to block,
 * and what to hide on pages. Scripts that lists carry ("+js", "#$#") and the rules that rewrite requests or
 * headers are left out.
 */
class Rules(lists: Iterable<Sequence<String>>) {
    private val block = Index()
    private val allow = Index()
    private val important = Index()
    private val stubs = Index()
    private val pages = Index() // pages where something is switched off (@@…$generichide and others)
    private val hide = HashMap<Long, MutableList<String>>() // by site
    private val unhide = HashMap<Long, MutableSet<String>>()
    private val simple = HashMap<String, MutableList<String>>() // ".class" and "#id" for any site
    private val always = ArrayList<String>() // other selectors for any site
    private val nowhere = HashSet<String>()

    /** How many filters are in use. */
    var size = 0
        private set

    init {
        val lines = lists.map(::used)
        // "$badfilter" takes back a filter from another list.
        val bad = lines.asSequence().flatten().filter { it.contains("badfilter") }.mapNotNull(::withoutBad).toHashSet()
        for (list in lines) for (line in list) if (line !in bad) add(line)
        for (i in listOf(block, allow, important, stubs, pages)) i.seal()
    }

    /** The lines with filters, without the parts that are for other ad blockers ("!#if …", "!#else", "!#endif"). */
    private fun used(list: Sequence<String>): List<String> {
        val out = ArrayList<String>()
        val inside = ArrayDeque<Boolean>()
        for (raw in list) {
            val line = raw.trim()
            when {
                line.startsWith("!#if ") -> inside.addLast(isTrue(line.substring(5)))
                line.startsWith("!#else") -> inside.removeLastOrNull()?.let { inside.addLast(!it) }
                line.startsWith("!#endif") -> inside.removeLastOrNull()
                line.isEmpty() || line[0] == '!' || line[0] == '[' || false in inside -> {}
                else -> out += line
            }
        }
        return out
    }

    private fun isTrue(condition: String) = condition.split("||").any { any ->
        any.split("&&").all { term ->
            val name = term.trim().trim('(', ')', ' ')
            if (name.startsWith('!')) name.substring(1) !in HERE else name in HERE
        }
    }

    private fun withoutBad(line: String): String? {
        val at = line.lastIndexOf('$')
        if (at < 0) return null
        val options = line.substring(at + 1).split(',')
        if ("badfilter" !in options) return null
        val rest = options - "badfilter"
        return if (rest.isEmpty()) line.substring(0, at) else line.substring(0, at + 1) + rest.joinToString(",")
    }

    // ---------------------------------------------------------------- reading

    private fun add(line: String) {
        if (line[0] == '#' && (line.length == 1 || line[1] == ' ')) return // a comment in lists of hosts
        val hash = line.indexOf('#')
        if (hash >= 0 && hash + 1 < line.length && line[hash + 1] in "#@?$%" && hiding(line, hash)) return
        network(line)
    }

    /** "site##selector" and the like. True when the line is one of those. */
    private fun hiding(line: String, at: Int): Boolean {
        val mark = MARKS.firstOrNull { line.startsWith(it, at) } ?: return false
        val exception = mark.contains('@')
        if (mark == "#$#" || mark == "#%#" || mark == "#@$#" || mark == "#@%#") return true
        var selector = line.substring(at + mark.length).trim()
        if (selector.isEmpty() || selector[0] == '+' || selector[0] == '^' || UNKNOWN.any { it in selector }) return true
        selector = selector.replace(":-abp-has(", ":has(")
        if (":-abp-" in selector || '{' in selector) return true
        size++
        val sites = if (at == 0) emptyList() else line.substring(0, at).lowercase().split(',')
        if (sites.any { it.startsWith('/') }) return true
        val on = sites.filter { !it.startsWith('~') }
        for (s in sites - on.toSet()) unhide.getOrPut(hash(s.substring(1))) { HashSet() } += selector
        when {
            exception && on.isEmpty() -> nowhere += selector
            exception -> for (s in on) unhide.getOrPut(hash(s)) { HashSet() } += selector
            on.isNotEmpty() -> for (s in on) hide.getOrPut(hash(s)) { ArrayList(2) } += selector
            else -> {
                // "div.ad" or ".ad > a" can only match where something with that class is on the page.
                val key = if (',' in selector) null else SIMPLE.find(selector)?.groupValues?.get(1)
                if (key != null) simple.getOrPut(key) { ArrayList(1) } += selector else always += selector
            }
        }
        return true
    }

    private fun network(source: String) {
        var line = source
        val exception = line.startsWith("@@")
        if (exception) line = line.substring(2)
        var options = ""
        val dollar = line.lastIndexOf('$')
        if (dollar >= 0 && dollar + 1 < line.length && (line[dollar + 1].isLetterOrDigit() || line[dollar + 1] in "~_") && ' ' !in line) {
            options = line.substring(dollar + 1)
            line = line.substring(0, dollar)
        }
        // Lists of hosts ("0.0.0.0 ads.example.com").
        if (' ' in line) {
            val host = HOSTS.matchEntire(line)?.groupValues?.get(1) ?: return
            line = "||$host^"
        }

        var kinds = 0
        var notKinds = 0
        var elsewhere = false // for something that isn't a request (or that can't be seen here)
        var flags = if (exception) ALLOW else 0
        var only: LongArray? = null
        var except: LongArray? = null
        var countries = false
        var to: LongArray? = null
        var notTo: LongArray? = null
        var stub: String? = null
        var off = 0 // what an exception switches off on a whole page
        var caseMatters = false
        if (options.isNotEmpty()) for (o in options.split(',')) {
            val not = o.startsWith('~')
            val name = o.substring(if (not) 1 else 0).substringBefore('=').lowercase()
            val value = o.substringAfter('=', "")
            val kind = KINDS[name]
            when {
                kind != null -> if (not) notKinds = notKinds or kind else kinds = kinds or kind
                name == "third-party" || name == "3p" || name == "strict3p" -> flags = flags or if (not) FIRST else THIRD
                name == "first-party" || name == "1p" || name == "strict1p" -> flags = flags or if (not) THIRD else FIRST
                name == "domain" || name == "from" -> {
                    val (no, yes) = value.lowercase().split('|').filter { it.isNotEmpty() }.partition { it.startsWith('~') }
                    if ((no + yes).any { '/' in it }) return
                    countries = countries || value.contains(".*")
                    if (yes.isNotEmpty()) only = yes.map(::hash).sorted().toLongArray()
                    if (no.isNotEmpty()) except = no.map { hash(it, 1) }.sorted().toLongArray()
                }
                name == "denyallow" -> notTo = value.lowercase().split('|').map(::hash).sorted().toLongArray()
                name == "to" -> {
                    val (no, yes) = value.lowercase().split('|').filter { it.isNotEmpty() }.partition { it.startsWith('~') }
                    if ((no + yes).any { '/' in it || '*' in it }) return
                    if (yes.isNotEmpty()) to = yes.map(::hash).sorted().toLongArray()
                    if (no.isNotEmpty()) notTo = no.map { hash(it, 1) }.sorted().toLongArray()
                }
                name == "important" -> flags = flags or IMPORTANT
                name == "match-case" -> caseMatters = true
                name == "redirect" || name == "rewrite" -> stub = value
                name == "redirect-rule" -> {
                    stub = value
                    flags = flags or ONLY_STUB
                }
                name == "empty" -> stub = "empty"
                name == "mp4" -> {
                    stub = "noop.mp4"
                    kinds = kinds or Kind.MEDIA
                }
                exception && name in OFF -> off = off or OFF.getValue(name)
                name in ELSEWHERE -> elsewhere = elsewhere || !not
                name == "all" || name.all { it == '_' } -> {}
                else -> return // something this can't do (changing headers, addresses, …)
            }
        }
        if (off != 0) {
            pages += filter(line, flags, off, only, except, countries, to, notTo, null, false) ?: return
            size++
        }
        if (kinds == 0 && (off != 0 || elsewhere)) return
        val forKinds = (if (kinds != 0) kinds else Kind.ALL) and notKinds.inv()
        if (forKinds == 0) return
        val f = filter(line, flags, forKinds, only, except, countries, to, notTo, stub, caseMatters) ?: return
        size++
        when {
            exception && stub != null -> {} // "don't answer with this": rare, and harmless to leave out
            exception -> allow += f
            flags and ONLY_STUB != 0 -> stubs += f
            flags and IMPORTANT != 0 -> important += f
            else -> block += f
        }
    }

    private fun filter(line: String, flags: Int, kinds: Int, only: LongArray?, except: LongArray?, countries: Boolean, to: LongArray?, notTo: LongArray?, stub: String?, caseMatters: Boolean): Filter? {
        var text = line
        var f = flags or (if (countries) COUNTRIES else 0) or (if (caseMatters) CASE else 0)
        if (text.length > 2 && text.startsWith('/') && text.endsWith('/')) {
            val regex = try {
                Regex(text.substring(1, text.length - 1), if (caseMatters) emptySet() else setOf(RegexOption.IGNORE_CASE))
            } catch (_: Exception) {
                return null
            }
            return Filter(emptyArray(), regex, f, kinds, only, except, to, notTo, stub)
        }
        if (text.startsWith("||")) {
            f = f or HOST
            text = text.substring(2)
        } else if (text.startsWith('|')) {
            f = f or START
            text = text.substring(1)
        }
        if (text.endsWith('|')) {
            f = f or END
            text = text.dropLast(1)
        }
        if (!caseMatters) text = text.lowercase()
        // "*" at an end says nothing (and undoes the anchor there).
        if (text.startsWith('*')) f = f and (HOST or START).inv()
        if (text.endsWith('*')) f = f and END.inv()
        val parts = text.split('*').filter { it.isNotEmpty() }.toTypedArray()
        if (parts.isEmpty()) {
            // A filter for everything has to be limited in some other way.
            if (only == null && to == null && kinds == Kind.ALL) return null
            f = f or ANY_ADDRESS
        }
        return Filter(parts, null, f, kinds, only, except, to, notTo, stub)
    }

    // ---------------------------------------------------------------- asking

    /** Null: let the request go. Otherwise it is blocked, and this is the answer to give. */
    fun check(url: String, page: Page, kinds: Int): Stub? {
        val r = Address(url, page, kinds)
        val hit = important.find(r) ?: block.find(r)?.takeIf { allow.find(r) == null } ?: return null
        val name = hit.stub ?: stubs.find(r)?.stub ?: return Stub.NOTHING
        return stubOf(name)
    }

    private fun stubOf(name: String): Stub = name.substringAfter("abp-resource:").substringBefore(':').let {
        when {
            it.endsWith(".js") || it.endsWith("js") || it.startsWith("noop.js") -> Stub.SCRIPT
            it.contains("gif") || it.contains("png") || it.contains("1x1") || it.contains("2x2") || it.contains("3x2") || it.contains("32x32") -> Stub.IMAGE
            it.contains("html") || it.contains("frame") -> Stub.FRAME
            it.contains("css") -> Stub.STYLE
            it.contains("mp4") -> Stub.VIDEO
            it.contains("mp3") -> Stub.AUDIO
            it == "none" -> Stub.NOTHING
            else -> Stub.TEXT
        }
    }

    private fun offOn(url: String, page: Page): Int {
        var off = 0
        for (what in listOf(OFF_ALL, OFF_HIDING, OFF_GENERIC, OFF_SITE)) if (pages.find(Address(url, page, what)) != null) off = off or what
        return off
    }

    /** Pages where a list switches blocking off altogether. */
    fun offFor(url: String, page: Page) = pages.find(Address(url, page, OFF_ALL)) != null

    /** What to hide on a page. [known]: ".class" and "#id" names on it; null for the part that doesn't depend on them. */
    fun hidden(url: String, page: Page, known: Collection<String>?): List<String> {
        val off = offOn(url, page)
        if (off and (OFF_ALL or OFF_HIDING) != 0) return emptyList()
        val shown = HashSet<String>(nowhere)
        for (d in page.domains) unhide[d]?.let(shown::addAll)
        val out = LinkedHashSet<String>()
        if (known == null) {
            if (off and OFF_SITE == 0) for (d in page.domains) hide[d]?.let(out::addAll)
            if (off and OFF_GENERIC == 0) out += always
        } else if (off and OFF_GENERIC == 0) {
            for (name in known) simple[name]?.let(out::addAll)
        }
        out -= shown
        return out.toList()
    }

    /** A request's address, taken apart once for all the filters. */
    internal class Address(address: String, val page: Page, val kinds: Int) {
        val url = address
        val low = address.lowercase()
        val hostStart: Int
        val hostEnd: Int
        val host: String
        val domains: LongArray
        val third: Boolean
        val tokens: IntArray

        init {
            val at = low.indexOf("://").let { if (it < 0) 0 else it + 3 }
            var end = at
            while (end < low.length && low[end] !in "/?#") end++
            val user = low.lastIndexOf('@', end - 1)
            hostStart = if (user >= at) user + 1 else at
            hostEnd = low.indexOf(':', hostStart).let { if (it in 0 until end) it else end }
            host = low.substring(hostStart, hostEnd)
            domains = domainsOf(host)
            third = !page.owns(host)
            tokens = tokensOf(low)
        }
    }

    internal class Filter(
        val parts: Array<String>,
        val regex: Regex?,
        val flags: Int,
        val kinds: Int,
        val only: LongArray?,
        val except: LongArray?,
        val to: LongArray?,
        val notTo: LongArray?,
        val stub: String?,
    ) {
        fun matches(r: Address): Boolean {
            if (kinds and r.kinds == 0) return false
            // "$ping,third-party" is about every address: a request that only might be a ping isn't enough for it.
            if (flags and ANY_ADDRESS != 0 && flags and ALLOW == 0 && r.kinds and kinds.inv() != 0) return false
            if (flags and THIRD != 0 && !r.third) return false
            if (flags and FIRST != 0 && r.third) return false
            if (only != null && !r.page.isIn(only, flags and COUNTRIES != 0)) return false
            if (except != null && r.page.isIn(except, flags and COUNTRIES != 0)) return false
            if (to != null && r.domains.none { to.binarySearch(it) >= 0 }) return false
            if (notTo != null && r.domains.any { notTo.binarySearch(it) >= 0 }) return false
            if (regex != null) return regex.containsMatchIn(r.url)
            if (parts.isEmpty()) return true
            return text(if (flags and CASE != 0) r.url else r.low, r.hostStart, r.hostEnd)
        }

        private fun text(url: String, hostStart: Int, hostEnd: Int): Boolean {
            if (flags and HOST != 0) {
                var at = hostStart
                while (at in hostStart until hostEnd) {
                    val end = part(url, parts[0], at)
                    if (end >= 0 && rest(url, end)) return true
                    at = url.indexOf('.', at).let { if (it < 0) -1 else it + 1 }
                }
                return false
            }
            if (flags and START != 0) {
                val end = part(url, parts[0], 0)
                return end >= 0 && rest(url, end)
            }
            for (at in 0..url.length) {
                val end = part(url, parts[0], at)
                if (end < 0) continue
                if (rest(url, end)) return true
                if (parts.size > 1) return false // later places for the first part can't help the others
            }
            return false
        }

        /** The other parts, each somewhere after the one before; the last one at the end if that is asked. */
        private fun rest(url: String, from: Int): Boolean {
            var at = from
            for (i in 1 until parts.size) {
                val last = i == parts.size - 1 && flags and END != 0
                var end = -1
                while (at <= url.length) {
                    end = part(url, parts[i], at)
                    if (end >= 0 && (!last || end == url.length)) break
                    end = -1
                    at++
                }
                if (end < 0) return false
                at = end
            }
            return flags and END == 0 || at == url.length
        }

        /** Where [part] ends when it is at [from]; -1 when it isn't there. "^" is a separator, or the end. */
        private fun part(url: String, part: String, from: Int): Int {
            var at = from
            for (c in part) {
                if (at >= url.length) {
                    if (c == '^') continue
                    return -1
                }
                val u = url[at]
                if (if (c == '^') u.isLetterOrDigit() || u in "_-.%" else c != u) return -1
                at++
            }
            return at
        }
    }

    /** Filters by a word that has to be in the address, so only a few have to be tried for each request. */
    private inner class Index {
        private var adding: ArrayList<Filter>? = ArrayList()
        private var words = IntArray(0)
        private var filters = emptyArray<Filter>()
        private var loose = emptyArray<Filter>()

        operator fun plusAssign(f: Filter) {
            adding!! += f
        }

        fun seal() {
            val all = adding!!
            adding = null
            // The rarest of a filter's words finds it best.
            val seen = IntArray(1 shl 16)
            val candidates = all.map { wordsOf(it) }
            for (w in candidates) for (t in w) seen[t and 0xffff]++
            val picked = all.indices.map { i -> candidates[i].minByOrNull { seen[it and 0xffff] } }
            loose = all.filterIndexed { i, _ -> picked[i] == null }.toTypedArray()
            val sorted = all.indices.filter { picked[it] != null }.sortedBy { picked[it] }
            words = IntArray(sorted.size) { picked[sorted[it]]!! }
            filters = Array(sorted.size) { all[sorted[it]] }
        }

        private fun wordsOf(f: Filter): IntArray {
            if (f.parts.isEmpty() || f.flags and CASE != 0) return IntArray(0)
            val out = ArrayList<Int>(4)
            for ((i, p) in f.parts.withIndex()) {
                var at = 0
                while (at < p.length) {
                    if (!isWord(p[at])) {
                        at++
                        continue
                    }
                    val from = at
                    while (at < p.length && isWord(p[at])) at++
                    // Only whole words: not one that could go on outside the filter's text.
                    val open = from == 0 && !(i == 0 && f.flags and (HOST or START) != 0)
                    val openEnd = at == p.length && !(i == f.parts.size - 1 && f.flags and END != 0)
                    if (!open && !openEnd) out += hash(p, from, at).toInt()
                }
            }
            return out.toIntArray()
        }

        fun find(r: Address): Filter? {
            for (t in r.tokens) {
                var i = words.binarySearch(t)
                if (i < 0) continue
                while (i > 0 && words[i - 1] == t) i--
                while (i < words.size && words[i] == t) {
                    if (filters[i].matches(r)) return filters[i]
                    i++
                }
            }
            return loose.firstOrNull { it.matches(r) }
        }
    }

    internal companion object {
        const val HOST = 1 // "||": at the start of a (sub)domain
        const val START = 2
        const val END = 4
        const val CASE = 8
        const val THIRD = 16
        const val FIRST = 32
        const val IMPORTANT = 64
        const val COUNTRIES = 128
        const val ONLY_STUB = 256
        const val ALLOW = 512
        const val ANY_ADDRESS = 1024 // no address text at all, only options

        const val OFF_ALL = 1
        const val OFF_HIDING = 2
        const val OFF_GENERIC = 4
        const val OFF_SITE = 8
        val OFF = mapOf(
            "document" to OFF_ALL, "doc" to OFF_ALL, "elemhide" to OFF_HIDING, "ehide" to OFF_HIDING,
            "generichide" to OFF_GENERIC, "ghide" to OFF_GENERIC, "specifichide" to OFF_SITE, "shide" to OFF_SITE,
        )
        val KINDS = mapOf(
            "script" to Kind.SCRIPT, "image" to Kind.IMAGE, "img" to Kind.IMAGE, "stylesheet" to Kind.STYLE, "css" to Kind.STYLE,
            "xmlhttprequest" to Kind.XHR, "xhr" to Kind.XHR, "subdocument" to Kind.FRAME, "frame" to Kind.FRAME, "font" to Kind.FONT,
            "media" to Kind.MEDIA, "ping" to Kind.PING, "beacon" to Kind.PING, "object" to Kind.OBJECT, "object-subrequest" to Kind.OBJECT, "other" to Kind.OTHER,
        )
        val MARKS = listOf("##", "#@#", "#?#", "#@?#", "#$#", "#@$#", "#%#", "#@%#")

        /** Parts of selectors only ad blockers know. */
        val UNKNOWN = listOf(
            ":has-text(", ":contains(", ":-abp-contains(", ":-abp-properties(", ":matches-", ":xpath(", ":upward(", ":nth-ancestor(", ":remove(", ":remove-attr(", ":remove-class(",
            ":style(", ":min-text-length(", ":others(", ":watch-attr", ":if(", ":if-not(", ":not-has(", ":shadow(",
        )
        val SIMPLE = Regex("^[a-z]*([.#][\\w-]+)(?=$|[\\s>+~:\\[.])", RegexOption.IGNORE_CASE)
        val ELSEWHERE = setOf("document", "doc", "main_frame", "popup", "popunder", "websocket", "webrtc", "inline-script", "inline-font", "genericblock")

        /** What "!#if" can ask, that is true here. */
        val HERE = setOf("true", "env_chromium", "ext_ublock", "ext_ghostery", "cap_user_stylesheet")
        val HOSTS = Regex("(?:0\\.0\\.0\\.0|127\\.0\\.0\\.1|::1?)\\s+([\\w.-]+\\.[\\w-]+)(?:\\s*#.*)?")

        fun isWord(c: Char) = c in 'a'..'z' || c in '0'..'9' || c == '%'

        fun tokensOf(url: String): IntArray {
            val out = ArrayList<Int>(32)
            var at = 0
            while (at < url.length) {
                if (!isWord(url[at])) {
                    at++
                    continue
                }
                val from = at
                while (at < url.length && isWord(url[at])) at++
                out += hash(url, from, at).toInt()
            }
            return out.toIntArray()
        }
    }
}
