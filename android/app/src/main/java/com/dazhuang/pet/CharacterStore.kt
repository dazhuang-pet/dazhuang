package com.dazhuang.pet

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.content.FileProvider
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.Locale
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/**
 * 安卓端本地角色与皮肤存储管理：
 * - 自定义角色与原装覆盖清单统一保存在 filesDir/characters/<charId>/
 * - 通过 WebViewAssetLoader 的 /petchar/ 路径提供静态资源访问
 * - 支持动作删除、重命名、删除角色、恢复原装默认以及 ZIP / .deskboy 导入导出
 */
object CharacterStore {
    private val IMAGE_EXTS = setOf("png", "webp", "gif", "jpg", "jpeg")

    fun charactersDir(ctx: Context): File =
        File(ctx.applicationContext.filesDir, "characters").apply { mkdirs() }

    private fun exportsDir(ctx: Context): File =
        File(ctx.applicationContext.filesDir, "exports").apply { mkdirs() }

    private fun sanitizeId(raw: String, fallback: String = "custom_char"): String {
        val cleaned = raw.lowercase(Locale.US)
            .replace(Regex("[^a-z0-9_-]+"), "_")
            .trim('_', '-')
        return if (cleaned.isNotEmpty()) cleaned.take(40) else fallback
    }

    private fun safeCharDir(ctx: Context, charId: String): File {
        val id = charId.trim()
        require(id.isNotEmpty() && !id.contains('/') && !id.contains('\\') && !id.contains("..")) {
            "无效的角色 ID"
        }
        return File(charactersDir(ctx), id)
    }

    private fun listRelativeFiles(root: File): List<String> {
        if (!root.isDirectory) return emptyList()
        val out = mutableListOf<String>()
        val base = root.canonicalPath
        fun walk(dir: File) {
            val kids = dir.listFiles() ?: return
            for (f in kids) {
                if (f.isDirectory) walk(f)
                else if (f.isFile) {
                    val rel = f.canonicalPath.removePrefix(base).trimStart(File.separatorChar)
                        .replace(File.separatorChar, '/')
                    if (rel.isNotEmpty()) out.add(rel)
                }
            }
        }
        walk(root)
        return out
    }

    fun listCharactersJson(ctx: Context): String {
        val arr = JSONArray()
        val root = charactersDir(ctx)
        val dirs = root.listFiles()?.filter { it.isDirectory }?.sortedBy { it.name } ?: emptyList()
        for (dir in dirs) {
            val id = dir.name
            val mf = File(dir, "character.json")
            if (!mf.isFile) continue
            try {
                val manifest = JSONObject(mf.readText(Charsets.UTF_8))
                val files = listRelativeFiles(dir).filter { !it.equals("character.json", ignoreCase = true) }
                val ovArr = JSONArray()
                files.forEach { ovArr.put(it) }
                val entry = JSONObject()
                    .put("id", id)
                    .put("builtin", id == "dazhuang")
                    .put("hasOverride", id == "dazhuang")
                    .put("manifest", manifest)
                    .put("overrideFiles", ovArr)
                    .put("rev", mf.lastModified())
                arr.put(entry)
            } catch (_: Exception) {
                // 跳过损坏清单
            }
        }
        return arr.toString()
    }

    fun saveCharacterManifest(ctx: Context, charId: String, manifestJson: String): String {
        return try {
            val dir = safeCharDir(ctx, charId)
            dir.mkdirs()
            val obj = JSONObject(manifestJson)
            obj.put("id", charId)
            File(dir, "character.json").writeText(obj.toString(2), Charsets.UTF_8)
            PetOverlayService.broadcast(ctx, "characters-changed", "{}")
            JSONObject().put("ok", true).toString()
        } catch (e: Exception) {
            JSONObject().put("__error", e.message ?: "保存角色清单失败").toString()
        }
    }

    /** URL 导入落盘：JS 抓取素材后以 base64 逐个写入角色目录（路径防穿越） */
    fun saveCharacterAsset(ctx: Context, charId: String, relPath: String, base64: String): String {
        return try {
            val dir = safeCharDir(ctx, charId)
            val rel = relPath.replace('\\', '/').trim('/')
            require(rel.isNotEmpty() && !rel.split('/').any { it == ".." || it == "." }) { "无效的素材路径" }
            val target = File(dir, rel)
            val dirCanonical = dir.canonicalPath + File.separator
            require(target.canonicalPath.startsWith(dirCanonical)) { "无效的素材路径" }
            target.parentFile?.mkdirs()
            val bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT)
            require(bytes.isNotEmpty()) { "素材内容为空" }
            target.writeBytes(bytes)
            JSONObject().put("ok", true).toString()
        } catch (e: Exception) {
            JSONObject().put("__error", e.message ?: "保存素材失败").toString()
        }
    }

    fun deleteCharacterAction(ctx: Context, charId: String, actionId: String): String {
        return try {
            val dir = safeCharDir(ctx, charId)
            val mf = File(dir, "character.json")
            if (!mf.isFile) throw IllegalStateException("角色清单不存在")
            val obj = JSONObject(mf.readText(Charsets.UTF_8))
            val actions = obj.optJSONArray("actions") ?: JSONArray()
            val nextActions = JSONArray()
            var removed = false
            for (i in 0 until actions.length()) {
                val a = actions.optJSONObject(i) ?: continue
                if (a.optString("id") == actionId) {
                    removed = true
                    continue
                }
                nextActions.put(a)
            }
            if (!removed) throw IllegalStateException("未找到指定动作")
            if (nextActions.length() == 0) throw IllegalStateException("至少需要保留一个动作")
            obj.put("actions", nextActions)

            val loop = obj.optJSONArray("defaultLoop")
            if (loop != null) {
                val nextLoop = JSONArray()
                for (i in 0 until loop.length()) {
                    val k = loop.optString(i)
                    if (k.isNotEmpty() && k != actionId) nextLoop.put(k)
                }
                if (nextLoop.length() == 0) {
                    val firstId = nextActions.optJSONObject(0)?.optString("id") ?: ""
                    if (firstId.isNotEmpty()) nextLoop.put(firstId)
                }
                obj.put("defaultLoop", nextLoop)
            }

            val bindings = obj.optJSONObject("bindings")
            if (bindings != null) {
                val keys = mutableListOf<String>()
                val it = bindings.keys()
                while (it.hasNext()) keys.add(it.next())
                for (k in keys) {
                    if (bindings.optString(k) == actionId) {
                        bindings.remove(k)
                    }
                }
            }
            if (obj.optString("defaultAction") == actionId) {
                val fallback = nextActions.optJSONObject(0)?.optString("id") ?: ""
                if (fallback.isNotEmpty()) obj.put("defaultAction", fallback)
            }
            mf.writeText(obj.toString(2), Charsets.UTF_8)
            PetOverlayService.broadcast(ctx, "characters-changed", "{}")
            JSONObject().put("ok", true).toString()
        } catch (e: Exception) {
            JSONObject().put("__error", e.message ?: "删除动作失败").toString()
        }
    }

    fun renameCharacter(ctx: Context, charId: String, newName: String): String {
        return try {
            val trimmed = newName.trim()
            if (trimmed.isEmpty()) throw IllegalArgumentException("角色名称不能为空")
            if (charId == "dazhuang") throw IllegalArgumentException("内置角色不支持重命名")
            if (trimmed == "大壮") throw IllegalArgumentException("不能与内置「大壮」重名")
            val existing = existingNames(ctx, excludeId = charId)
            if (existing.contains(trimmed.lowercase(Locale.US))) {
                throw IllegalArgumentException("已存在同名角色")
            }
            val dir = safeCharDir(ctx, charId)
            val mf = File(dir, "character.json")
            if (!mf.isFile) throw IllegalStateException("角色不存在")
            val obj = JSONObject(mf.readText(Charsets.UTF_8))
            obj.put("name", trimmed)
            mf.writeText(obj.toString(2), Charsets.UTF_8)
            PetOverlayService.broadcast(ctx, "characters-changed", "{}")
            JSONObject().put("ok", true).put("name", trimmed).toString()
        } catch (e: Exception) {
            JSONObject().put("__error", e.message ?: "重命名失败").toString()
        }
    }

    fun deleteCharacter(ctx: Context, charId: String): String {
        return try {
            if (charId == "dazhuang") throw IllegalArgumentException("内置角色不可删除")
            val dir = safeCharDir(ctx, charId)
            if (dir.exists()) dir.deleteRecursively()
            val payload = JSONObject().put("deleted", charId).toString()
            PetOverlayService.broadcast(ctx, "characters-changed", payload)
            JSONObject().put("ok", true).toString()
        } catch (e: Exception) {
            JSONObject().put("__error", e.message ?: "删除角色失败").toString()
        }
    }

    fun resetBuiltinCharacter(ctx: Context): String {
        return try {
            val dir = safeCharDir(ctx, "dazhuang")
            if (dir.exists()) dir.deleteRecursively()
            PetOverlayService.broadcast(ctx, "characters-changed", "{}")
            JSONObject().put("ok", true).toString()
        } catch (e: Exception) {
            JSONObject().put("__error", e.message ?: "恢复原装默认失败").toString()
        }
    }

    private fun existingIds(ctx: Context): Set<String> {
        val set = mutableSetOf("dazhuang")
        charactersDir(ctx).listFiles()?.forEach { if (it.isDirectory) set.add(it.name.lowercase(Locale.US)) }
        return set
    }

    private fun existingNames(ctx: Context, excludeId: String = ""): Set<String> {
        val set = mutableSetOf("大壮")
        charactersDir(ctx).listFiles()?.forEach { dir ->
            if (!dir.isDirectory || dir.name == excludeId) return@forEach
            val mf = File(dir, "character.json")
            if (mf.isFile) {
                try {
                    val n = JSONObject(mf.readText(Charsets.UTF_8)).optString("name", "").trim()
                    if (n.isNotEmpty()) set.add(n.lowercase(Locale.US))
                } catch (_: Exception) {}
            }
        }
        return set
    }

    private fun uniqueId(base: String, used: Set<String>): String {
        var cand = sanitizeId(base, "custom_char")
        if (cand == "dazhuang") cand = "dazhuang_custom"
        if (!used.contains(cand.lowercase(Locale.US))) return cand
        var n = 2
        while (used.contains("${cand}_$n".lowercase(Locale.US))) n++
        return "${cand}_$n"
    }

    private fun uniqueName(base: String, used: Set<String>): String {
        val clean = base.trim().ifEmpty { "自定义角色" }
        if (!used.contains(clean.lowercase(Locale.US))) return clean
        var n = 2
        while (used.contains("$clean ($n)".lowercase(Locale.US))) n++
        return "$clean ($n)"
    }

    fun importCharacterZip(ctx: Context, uri: Uri): String {
        val tmp = File(ctx.cacheDir, "import_zip_${System.currentTimeMillis()}").apply { mkdirs() }
        try {
            val stream = ctx.contentResolver.openInputStream(uri)
                ?: throw IllegalStateException("无法读取所选文件")
            val tmpCanonical = tmp.canonicalPath + File.separator
            var extractedCount = 0
            ZipInputStream(BufferedInputStream(stream)).use { zis ->
                var entry: ZipEntry? = zis.nextEntry
                while (entry != null) {
                    val rawName = entry.name.replace('\\', '/').trimStart('/')
                    if (rawName.isNotEmpty() && !rawName.startsWith("__MACOSX/") && !rawName.contains("..")) {
                        val outFile = File(tmp, rawName)
                        if (outFile.canonicalPath.startsWith(tmpCanonical)) {
                            if (entry.isDirectory) {
                                outFile.mkdirs()
                            } else {
                                outFile.parentFile?.mkdirs()
                                FileOutputStream(outFile).use { fos ->
                                    zis.copyTo(fos)
                                }
                                extractedCount++
                            }
                        }
                    }
                    zis.closeEntry()
                    entry = zis.nextEntry
                }
            }
            if (extractedCount == 0) throw IllegalStateException("压缩包为空或不是有效的角色包")

            // 解包单层根目录（例如 zip 内自带一层 <charName>/character.json）
            var srcRoot = tmp
            while (true) {
                val kids = srcRoot.listFiles()?.filter { it.name != "__MACOSX" } ?: emptyList()
                if (kids.size == 1 && kids[0].isDirectory && !File(srcRoot, "character.json").isFile) {
                    srcRoot = kids[0]
                } else break
            }

            val manifestFile = File(srcRoot, "character.json")
            val usedIds = existingIds(ctx)
            val usedNames = existingNames(ctx)
            val noticeList = mutableListOf<String>()

            val manifestObj: JSONObject = if (manifestFile.isFile) {
                JSONObject(manifestFile.readText(Charsets.UTF_8))
            } else {
                // 纯图片包自动生成基础 character.json
                val imgs = listRelativeFiles(srcRoot).filter { rel ->
                    val ext = rel.substringAfterLast('.', "").lowercase(Locale.US)
                    IMAGE_EXTS.contains(ext)
                }.sorted()
                if (imgs.isEmpty()) throw IllegalStateException("未在压缩包中找到 character.json 或图片素材")
                val actions = JSONArray()
                val loop = JSONArray()
                imgs.forEachIndexed { idx, rel ->
                    val stem = rel.substringAfterLast('/').substringBeforeLast('.')
                    val aid = sanitizeId(stem, "act_${idx + 1}")
                    val frames = JSONArray().put(JSONObject().put("file", rel))
                    actions.put(JSONObject()
                        .put("id", aid)
                        .put("label", stem.ifEmpty { "动作 ${idx + 1}" })
                        .put("category", "idle")
                        .put("playback", "loop")
                        .put("frameDur", 0.24)
                        .put("frames", frames))
                    loop.put(aid)
                }
                noticeList.add("已按纯图片包自动生成动作清单")
                JSONObject()
                    .put("id", sanitizeId(srcRoot.name, "imported_pet"))
                    .put("name", srcRoot.name.takeIf { it != tmp.name } ?: "导入角色")
                    .put("actions", actions)
                    .put("defaultLoop", loop)
                    .put("defaultAction", loop.optString(0, "act_1"))
            }

            val rawId = manifestObj.optString("id", "").ifBlank { srcRoot.name }
            val rawName = manifestObj.optString("name", "").ifBlank { rawId }
            val finalId = uniqueId(rawId, usedIds)
            val finalName = uniqueName(rawName, usedNames)
            if (finalId != rawId || finalName != rawName) {
                noticeList.add("重名已自动避让为「$finalName」")
            }
            manifestObj.put("id", finalId)
            manifestObj.put("name", finalName)

            val targetDir = safeCharDir(ctx, finalId)
            if (targetDir.exists()) targetDir.deleteRecursively()
            targetDir.mkdirs()
            srcRoot.copyRecursively(targetDir, overwrite = true)
            File(targetDir, "character.json").writeText(manifestObj.toString(2), Charsets.UTF_8)

            PetOverlayService.broadcast(ctx, "characters-changed", "{}")
            return JSONObject()
                .put("id", finalId)
                .put("name", finalName)
                .put("notice", noticeList.joinToString("；"))
                .toString()
        } catch (e: Exception) {
            return JSONObject().put("__error", e.message ?: "导入角色包失败").toString()
        } finally {
            tmp.deleteRecursively()
        }
    }

    private fun zipAssetDir(ctx: Context, assetPrefix: String, zipPrefix: String, zos: ZipOutputStream, added: MutableSet<String>) {
        val list = ctx.assets.list(assetPrefix) ?: return
        for (name in list) {
            val childAsset = if (assetPrefix.isEmpty()) name else "$assetPrefix/$name"
            val childZip = if (zipPrefix.isEmpty()) name else "$zipPrefix/$name"
            val sub = ctx.assets.list(childAsset)
            if (sub != null && sub.isNotEmpty()) {
                zipAssetDir(ctx, childAsset, childZip, zos, added)
            } else {
                if (added.add(childZip.lowercase(Locale.US))) {
                    try {
                        ctx.assets.open(childAsset).use { ins ->
                            zos.putNextEntry(ZipEntry(childZip))
                            ins.copyTo(zos)
                            zos.closeEntry()
                        }
                    } catch (_: Exception) {}
                }
            }
        }
    }

    fun exportCharacterZip(ctx: Context, charId: String): String {
        return try {
            val id = charId.ifBlank { "dazhuang" }
            val dir = safeCharDir(ctx, id)
            var displayName = id
            val mf = File(dir, "character.json")
            if (mf.isFile) {
                try {
                    val n = JSONObject(mf.readText(Charsets.UTF_8)).optString("name", "").trim()
                    if (n.isNotEmpty()) displayName = n
                } catch (_: Exception) {}
            } else if (id == "dazhuang") {
                displayName = "大壮"
            }
            val safeFile = displayName.replace(Regex("[\\\\/:*?\"<>|\\s]+"), "_").ifBlank { id }
            val outFile = File(exportsDir(ctx), "${safeFile}.zip")
            if (outFile.exists()) outFile.delete()

            val added = mutableSetOf<String>()
            ZipOutputStream(BufferedOutputStream(FileOutputStream(outFile))).use { zos ->
                // 先写本地目录（覆盖文件优先）
                if (dir.isDirectory) {
                    val rels = listRelativeFiles(dir)
                    for (rel in rels) {
                        val f = File(dir, rel)
                        if (f.isFile && added.add(rel.lowercase(Locale.US))) {
                            zos.putNextEntry(ZipEntry(rel))
                            FileInputStream(f).use { it.copyTo(zos) }
                            zos.closeEntry()
                        }
                    }
                }
                // 若是内置大壮，把 APK 内置素材一并打包进 ZIP（跳过已被覆盖的同名路径）
                if (id == "dazhuang") {
                    zipAssetDir(ctx, "pet/assets", "assets", zos, added)
                }
                if (added.isEmpty()) throw IllegalStateException("该角色没有可导出的素材文件")
            }

            val shareUri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.fileprovider", outFile)
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = "application/zip"
                putExtra(Intent.EXTRA_STREAM, shareUri)
                putExtra(Intent.EXTRA_SUBJECT, "DeskBoy 角色包：$displayName")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val chooser = Intent.createChooser(sendIntent, "导出角色包 · $displayName").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            ctx.startActivity(chooser)

            JSONObject()
                .put("ok", true)
                .put("fileName", outFile.name)
                .toString()
        } catch (e: Exception) {
            JSONObject().put("__error", e.message ?: "导出角色包失败").toString()
        }
    }
}
