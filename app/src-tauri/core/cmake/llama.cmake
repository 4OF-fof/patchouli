# llama.cpp の CMake の各 project() のあとに読む（.cargo/config.toml の CMAKE_PROJECT_INCLUDE）。
# Vulkan のシェーダー生成ツールを組む ExternalProject を Windows の Visual Studio で組めるようにする。

# 既定の置き場所ではパスが 260 文字を超え、MSVC が PDB を開けない
set_property(DIRECTORY PROPERTY EP_PREFIX "${CMAKE_BINARY_DIR}/ep")

# MSBuild が手順の依存を見落として構成とビルドを同時に流すため、ExternalProject の手順は順に流す。
# 関数は定義したときの方針で動くので、最初に読み込む前に決めておく
cmake_policy(SET CMP0147 OLD)
include(ExternalProject)
