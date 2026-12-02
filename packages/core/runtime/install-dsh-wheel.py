"""Install the repository-pinned DSH runtime wheel into a fresh private venv."""
import configparser
import os
from pathlib import Path
import shutil
import stat
import sys
import sysconfig
import zipfile
from email.parser import BytesParser

MODULE = "deepseek_harness_runtime"
DIST = "deepseek-harness-runtime-bin"
RUNTIME = f"{MODULE}/runtime/deepseek-harness-sdk-runtime-linux-arm64"
TAG = "py3-none-manylinux_2_28_aarch64"


def install(wheel, version):
    prefix = Path(sys.prefix).resolve()
    if sys.version_info < (3, 10) or sys.prefix == sys.base_prefix:
        raise ValueError("需要独立的 Python 3.10+ 虚拟环境")
    info = f"deepseek_harness_runtime_bin-{version}.dist-info"
    with zipfile.ZipFile(wheel) as archive:
        metadata = BytesParser().parsebytes(archive.read(f"{info}/METADATA"))
        descriptor = BytesParser().parsebytes(archive.read(f"{info}/WHEEL"))
        entry_points = configparser.ConfigParser(interpolation=None)
        entry_points.read_string(archive.read(f"{info}/entry_points.txt").decode("utf-8"))
        if (metadata["Name"] != DIST or metadata["Version"] != version or metadata.get_all("Requires-Dist")
                or TAG not in descriptor.get_all("Tag", [])
                or entry_points.get("console_scripts", "dsh") != MODULE + ":main"):
            raise ValueError("wheel 的包身份、平台标签、依赖或命令入口不符合模板")
        site = Path(sysconfig.get_path("purelib" if descriptor["Root-Is-Purelib"].lower() == "true" else "platlib")).resolve()
        if not site.is_relative_to(prefix):
            raise ValueError("安装目标超出虚拟环境")

        seen = set()
        required = {f"{MODULE}/__init__.py", RUNTIME, RUNTIME + "-rg"}
        total = 0
        for entry in archive.infolist():
            name = entry.filename.rstrip("/")
            parts = name.split("/")
            mode = entry.external_attr >> 16
            kind = stat.S_IFMT(mode)
            total += entry.file_size
            if (name in seen or any(part in ("", ".", "..") for part in parts)
                    or "\\" in name or ":" in name or parts[0] not in (MODULE, info)
                    or kind not in (0, stat.S_IFREG, stat.S_IFDIR)
                    or total > 512 * 1024 * 1024):
                raise ValueError("wheel 含非预期路径、文件类型或大小")
            seen.add(name)
            dest = site.joinpath(*parts)
            if not dest.resolve().is_relative_to(site):
                raise ValueError("wheel 文件越出安装目录")
            if entry.is_dir():
                dest.mkdir(mode=0o700, parents=True, exist_ok=True)
                continue
            if kind == stat.S_IFDIR or (name in (RUNTIME, RUNTIME + "-rg") and not mode & 0o111):
                raise ValueError("wheel 运行时文件模式无效")
            dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
            with archive.open(entry) as source, dest.open("xb") as out:
                shutil.copyfileobj(source, out, 1024 * 1024)
            dest.chmod(0o700 if mode & 0o111 else 0o600)
            required.discard(name)
        if required:
            raise ValueError("wheel 缺少运行时文件")

    command = prefix / "bin" / "dsh"
    with command.open("x", encoding="utf-8") as out:
        # A POSIX/Python launcher resolves the venv relative to itself even
        # after the staged release directory has been renamed or rolled back.
        out.write("#!/bin/sh\n'''exec' \"$(dirname \"$0\")/python\" -I \"$0\" \"$@\"\n' '''\n"
                  "from deepseek_harness_runtime import main\nraise SystemExit(main())\n")
    command.chmod(0o700)


if __name__ == "__main__":
    os.umask(0o077)
    install(sys.argv[1], sys.argv[2])
