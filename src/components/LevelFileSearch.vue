<template>
  <div class="control-panel animate-fadeInUp">
    <div class="form-grid">
      <div class="form-group">
        <label class="form-label">届次：</label>
        <select v-model="selectedYear" @change="onYearChange" class="form-control hover-scale">
          <option value="">请选择届次</option>
          <option v-for="year in availableYears" :key="year" :value="year">
            {{ year }}年第{{ getEditionNumber(year) }}届
          </option>
        </select>
      </div>
      <div class="form-group animate-scaleIn" v-if="selectedYear">
        <label class="form-label">轮次：</label>
        <select v-model="selectedRound" @change="onRoundChange" class="form-control hover-scale">
          <option value="">全部轮次</option>
          <option v-for="round in availableRounds" :key="round.key" :value="round.key">
            {{ round.name }}
          </option>
        </select>
      </div>
      <div class="form-group" style="min-width:220px;flex:1;">
        <label class="form-label">关键词：</label>
        <div class="search-input-group">
          <input
            v-model="searchKeyword"
            type="text"
            placeholder="输入选手名或文件名关键词"
            class="form-control hover-scale"
          >
        </div>
      </div>
      <div class="form-group music-pack-download" v-if="currentMusicPackName">
        <label class="form-label">音乐包：</label>
        <button @click="downloadMusicPack" class="btn-primary" title="下载本届音乐包">
          下载本届音乐包
        </button>
      </div>
    </div>
  </div>
  <div v-if="loading" class="loading-state animate-pulse">
    <div class="loading-spinner"></div>
    <div class="loading-text">{{ getLoadingText() }}<span class="loading-dots"></span></div>
  </div>
  <div v-if="error" class="error-state">
    错误: {{ error }}
  </div>
  <div v-if="searchResults && searchResults.length > 0" class="content-panel animate-fadeInUp">
    <div class="section-title">
      <h3>关卡文件 ({{ searchResults.length }} 个)</h3>
    </div>
    <div class="table-wrapper">
      <table class="table-base file-table">
        <thead>
          <tr>
            <th>选手</th>
            <th>文件名</th>
            <th>年份</th>
            <th>轮次</th>
            <th>分组</th>
            <th>MW 版本</th>
            <th>文件时间</th>
            <th>文件大小</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="(file) in searchResults"
            :key="file.path"
            class="table-row"
          >
            <td>
              <span class="player-code" v-if="file.playerCode !== file.playerName"><template v-for="(part, partIndex) in highlightParts(file.playerCode)" :key="partIndex"><mark v-if="part.highlight" class="search-highlight">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
              <span class="player-name-text"><template v-for="(part, partIndex) in highlightParts(file.playerName || '-')" :key="partIndex"><mark v-if="part.highlight" class="search-highlight">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></span>
            </td>
            <td class="filename"><template v-for="(part, partIndex) in highlightParts(file.name)" :key="partIndex"><mark v-if="part.highlight" class="search-highlight">{{ part.text }}</mark><template v-else>{{ part.text }}</template></template></td>
            <td>{{ file.year || '-' }}</td>
            <td>{{ getRefinedRoundType(file) }}</td>
            <td>{{ file.groupCode ? getGroupDisplayName(file.groupCode) : '-' }}</td>
            <td>{{ file.mwVersion || '-' }}</td>
            <td>{{ formatDate(file.mtime) }}</td>
            <td class="file-size">{{ formatFileSize(file.size) }}</td>
            <td class="actions">
              <button @click.stop="downloadLevel(file)" class="download-btn hover-scale" title="下载关卡文件">
                下载
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
  <div v-if="searched && (!searchResults || searchResults.length === 0)" class="no-result">
    没有找到符合条件的关卡文件
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import {
  fetchLevelFilesFromLocal,
  matchPlayerName,
  type LevelFile
} from '../utils/levelFileHelper'
import { loadUserData } from '../utils/userDataProcessor'
import { fetchMarioWorkerYaml } from '../utils/yamlLoader'
import { getRoundChineseName } from '../utils/roundNames'
import { getGroupDisplayName } from '../utils/levelMatcher'
import { getEditionNumber, getEditionDisplayText } from '../utils/editionHelper'
import type { MWCupYamlDoc, RoundConfig } from '../types/mwcup'

// 关卡下载基础URL
const LEVELS_BASE_URL = 'https://levels.smwp.marioforever.net/Mario Worker 杯/'
// 音乐包下载基础URL（file.marioforever.net 网盘）
const MUSIC_PACK_BASE_URL = 'https://file.marioforever.net/Mario Worker/Mario Worker 杯/'

// 选择器模式的数据
const selectedYear = ref('')
const selectedRound = ref('')
const availableYears = ref<number[]>([])
const availableRounds = ref<{ key: string; name: string }[]>([])
const availablePlayers = ref<{ code: string; name: string }[]>([])

// 搜索模式的数据
const searchKeyword = ref('')

// 通用数据
const loading = ref(false)
const error = ref('')
const searchResults = ref<LevelFile[]>([])
const searched = ref(false)

// 缓存的 YAML 数据
let yamlData: MWCupYamlDoc | null = null

interface HighlightPart {
  text: string
  highlight: boolean
}

// 引号包裹（且内容非空）时为精确匹配，高亮时去掉引号
const isExactKeyword = computed(() => {
  const keyword = searchKeyword.value.trim()
  return keyword.length > 2 && keyword.startsWith('"') && keyword.endsWith('"')
})
const processedKeyword = computed(() => {
  const keyword = searchKeyword.value.trim()
  return isExactKeyword.value ? keyword.slice(1, -1) : keyword
})

// 当前选中届次的音乐包文件名（无则为空，不显示下载按钮）
const currentMusicPackName = computed(() => {
  if (!selectedYear.value) return ''
  return yamlData?.season?.[selectedYear.value]?.music_pack || ''
})

onMounted(() => {
  loadYamlData()
})

async function loadYamlData() {
  try {
    yamlData = await fetchMarioWorkerYaml()
    if (yamlData?.season) {
      availableYears.value = Object.keys(yamlData.season)
        .map(year => parseInt(year))
        .sort((a, b) => b - a) // 降序排列
    }
  } catch (err) {
    console.error('Failed to load YAML data:', err)
  }
}

function onYearChange() {
  selectedRound.value = ''
  availableRounds.value = []

  if (selectedYear.value && yamlData?.season?.[selectedYear.value]?.rounds) {
    const rounds = yamlData.season[selectedYear.value].rounds
    const roundList: { key: string; name: string }[] = []

    for (const [roundKey, roundData] of Object.entries(rounds)) {
      // 检查是否是逗号分隔的多轮次（如 "G1,G2,G3,G4"）
      if (roundKey.includes(',')) {
        const singleRounds = roundKey.split(',').map(r => r.trim());
        for (const singleRound of singleRounds) {
          roundList.push({
            key: singleRound,
            name: getRoundChineseName(singleRound, Object.assign({}, roundData, { year: String(selectedYear.value) }))
          });
        }
        continue;
      }

      // 处理普通的单轮次
      roundList.push({
        key: roundKey,
        name: getRoundChineseName(roundKey, Object.assign({}, roundData, { year: String(selectedYear.value) }))
      });
    }

    // 按轮次类型排序
    roundList.sort((a, b) => {
      const order = ['P1', 'P2', 'I1', 'I2', 'I3', 'I4', 'G1', 'G2', 'G3', 'G4', 'Q1', 'Q2', 'Q', 'R1', 'R2', 'R3', 'R', 'S1', 'S2', 'S', 'F1', 'F2', 'F3', 'F']
      const aIndex = order.indexOf(a.key)
      const bIndex = order.indexOf(b.key)
      if (aIndex === -1 && bIndex === -1) return a.key.localeCompare(b.key)
      if (aIndex === -1) return 1
      if (bIndex === -1) return -1
      return aIndex - bIndex
    })

    availableRounds.value = roundList
  }
}

function onRoundChange() {
  if (selectedYear.value && selectedRound.value && yamlData?.season?.[selectedYear.value]?.rounds) {
    const rounds = yamlData.season[selectedYear.value].rounds
    let targetRoundData: RoundConfig | null = null

    // 查找包含当前选中轮次的轮次数据
    for (const [roundKey, roundData] of Object.entries(rounds)) {
      // 检查是否是逗号分隔的多轮次
      if (roundKey.includes(',')) {
        const singleRounds = roundKey.split(',').map(r => r.trim());
        if (singleRounds.includes(selectedRound.value)) {
          targetRoundData = roundData;
          break;
        }
      }

      // 直接匹配单轮次
      else if (roundKey === selectedRound.value) {
        targetRoundData = roundData;
        break;
      }
    }

    if (targetRoundData && targetRoundData.players) {
      const playerList: { code: string; name: string }[] = []

      // 检查选手数据格式
      if (Array.isArray(targetRoundData.players)) {
        // 数组格式（如P2轮次）：[选手名1, 选手名2, ...]
        // 对于数组格式，直接使用选手名作为code，不添加编号
        targetRoundData.players.forEach((playerName: string) => {
          if (typeof playerName === 'string') {
            playerList.push({
              code: playerName,
              name: playerName
            })
          }
        })
      } else if (typeof targetRoundData.players === 'object') {
        // 对象格式：分组结构
        for (const [groupKey, group] of Object.entries(targetRoundData.players)) {
          if (group && typeof group === 'object') {
            // 嵌套分组格式
            if (!Array.isArray(group)) {
              for (const [code, name] of Object.entries(group)) {
                if (typeof name === 'string') {
                  playerList.push({ code, name })
                }
              }
            }
          } else if (typeof group === 'string') {
            // 直接的 code: name 格式
            playerList.push({ code: groupKey, name: group })
          }
        }
      }

      // 过滤掉选手码以波浪号（~）开头的选手
      availablePlayers.value = playerList.filter(player => !player.code.startsWith('~'))
    }
  }
}

/**
 * 将文本按搜索关键词拆分为普通片段与高亮片段（不区分大小写）
 */
function highlightParts(text: string | null | undefined): HighlightPart[] {
  const source = text || ''
  const keyword = processedKeyword.value
  if (!keyword) return [{ text: source, highlight: false }]

  const lowerSource = source.toLowerCase()
  const lowerKeyword = keyword.toLowerCase()
  const parts: HighlightPart[] = []
  let cursor = 0
  let index = lowerSource.indexOf(lowerKeyword)

  while (index !== -1) {
    if (index > cursor) {
      parts.push({ text: source.slice(cursor, index), highlight: false })
    }
    parts.push({ text: source.slice(index, index + keyword.length), highlight: true })
    cursor = index + keyword.length
    index = lowerSource.indexOf(lowerKeyword, cursor)
  }

  if (cursor < source.length) {
    parts.push({ text: source.slice(cursor), highlight: false })
  }
  return parts.length > 0 ? parts : [{ text: source, highlight: false }]
}

function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B'
  const k = 1024
  const sizes = ['B', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
}

function formatDate(dateStr: string): string {
  return new Date(dateStr).toLocaleString('zh-CN')
}

function getLoadingText(): string {
  if (selectedRound.value) {
    return '正在加载该轮次所有文件...'
  }
  if (selectedYear.value) {
    return `正在加载${selectedYear.value}年全部关卡...`
  }
  return '正在加载关卡文件...'
}

function downloadLevel(file: LevelFile) {
  const url = `${LEVELS_BASE_URL}${file.path}`
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

// 下载当前届次音乐包
function downloadMusicPack() {
  if (!currentMusicPackName.value) return
  // 届次中文名（如“2026年第十五届”），与 rankingCalculator 的 editionMap 对应值一致
  const editionName = getEditionDisplayText(selectedYear.value)
  const url = MUSIC_PACK_BASE_URL + encodeURIComponent(editionName) + '/' + encodeURIComponent(currentMusicPackName.value)
  // 新窗口打开音乐包链接
  window.open(url, '_blank')
}

/**
 * 判断某年P1是否为热身赛
 */
function isWarmupRound(year: number, roundKey: string): boolean {
  if (roundKey !== 'P1') return false;
  if (!yamlData?.season?.[year]?.rounds?.P1) return false;
  return yamlData.season[year].rounds.P1.is_warmup === true;
}

function getRefinedRoundType(file: LevelFile): string {
  if (!file.roundKey) return file.roundType || '-';
  const year = file.year;
  const roundKey = file.roundKey;
  let roundName = '';
  // 2019年小组赛特殊处理
  if (year === 2019 && roundKey.startsWith('G')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      roundName = `小组赛第${['一','二','三','四'][idx-1]||idx}题`;
    }
  }
  else if (roundKey.startsWith('G')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      roundName = `小组赛第${['一','二','三','四'][idx-1]||idx}轮`;
    }
  }
  else if (year === 2012 && roundKey.startsWith('I')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      roundName = `初赛第${['一','二','三','四'][idx-1]||idx}轮`;
    }
  }
  else if (roundKey.startsWith('I')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      roundName = `初赛第${['一','二','三','四'][idx-1]||idx}题`;
    }
  }
  else if (roundKey === 'R') {
    roundName = '复赛';
  }
  else if (roundKey.startsWith('R')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      roundName = `复赛第${['一','二','三'][idx-1]||idx}题`;
    }
  }
  else if (roundKey === 'Q') {
    roundName = '四分之一决赛';
  }
  else if (roundKey.startsWith('Q')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      roundName = `四分之一决赛第${['一','二'][idx-1]||idx}轮`;
    }
  }
  else if (roundKey === 'S') {
    roundName = '半决赛';
  }
  else if (roundKey.startsWith('S')) {
    const idx = parseInt(roundKey.slice(1), 10);
    if (!isNaN(idx)) {
      roundName = `半决赛第${['一','二'][idx-1]||idx}轮`;
    }
  }
  // 预赛/热身赛/资格赛判断
  else if (roundKey === 'P1') {
    if (typeof year === 'number' && isWarmupRound(year, roundKey)) {
      roundName = '热身赛';
    } else {
      roundName = '预选赛';
    }
  }
  else {
    roundName = file.roundType || '-';
  }

  // 添加subject信息，直接显示在轮次名称旁，不加空格
  if (file.subject) {
    roundName += file.subject;
  }

  return roundName;
}

// 防抖定时器与请求序号（避免旧请求覆盖新结果）
let searchDebounceTimer: number | null = null
let searchRequestId = 0

// 自动搜索：监听所有筛选项和关键词变化；无筛选时加载全部关卡
watch([selectedYear, selectedRound, searchKeyword], () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = window.setTimeout(() => {
    searchBySelectorAndKeyword();
  }, 200);
}, { immediate: true });

function searchBySelectorAndKeyword() {
  const requestId = ++searchRequestId;
  const keyword = processedKeyword.value;
  const isExact = isExactKeyword.value;
  loading.value = true;
  error.value = '';
  searchResults.value = [];
  searched.value = false;

  Promise.all([
    fetchLevelFilesFromLocal(),
    loadUserData()
  ]).then(async ([files, users]) => {
    if (requestId !== searchRequestId) return;
    let results = files;
    // 先按筛选条件过滤（如果有）
    if (selectedYear.value) {
      results = results.filter(file => {
        if (file.year !== parseInt(selectedYear.value)) return false;
        if (selectedRound.value && file.roundKey !== selectedRound.value) return false;
        return true;
      });
    }
    // 再按关键词过滤（如果有）
    if (keyword) {
      const lowerKeyword = keyword.toLowerCase();
      results = results.filter(file => {
        if (isExact) {
          return (file.name && file.name.toLowerCase() === lowerKeyword) ||
                 (file.playerCode && file.playerCode.toLowerCase() === lowerKeyword) ||
                 matchPlayerName(file.playerName, keyword, users, true);
        } else {
          return (
            (file.name && file.name.toLowerCase().includes(lowerKeyword)) ||
            (file.playerCode && file.playerCode.toLowerCase().includes(lowerKeyword)) ||
            matchPlayerName(file.playerName, keyword, users, false)
          );
        }
      });
    }
    // 排序逻辑
    const roundOrder = ['P1', 'P2', 'I1', 'I2', 'I3', 'I4', 'G1', 'G2', 'G3', 'G4', 'Q1', 'Q2', 'Q', 'R1', 'R2', 'R3', 'R', 'S1', 'S2', 'S', 'F1', 'F2', 'F3', 'F'];
    if (selectedYear.value && selectedRound.value) {
      try {
        const { buildPlayerJudgeMap } = await import('../utils/scoreCalculator');
        const playerMapResult = buildPlayerJudgeMap(yamlData!, selectedYear.value, selectedRound.value);
        const playerCodeOrderMap = new Map(Object.keys(playerMapResult.players || {}).map((code, index) => [code, index]));
        results.sort((a, b) => {
          const orderA = playerCodeOrderMap.get(a.playerCode || '');
          const orderB = playerCodeOrderMap.get(b.playerCode || '');
          if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
            return orderA - orderB;
          }
          return a.name.localeCompare(b.name);
        });
      } catch {
        results.sort((a, b) => a.name.localeCompare(b.name));
      }
    } else if (selectedYear.value) {
      try {
        const roundGroups = new Map<string, LevelFile[]>();
        results.forEach(file => {
          const round = file.roundKey || '';
          if (!roundGroups.has(round)) {
            roundGroups.set(round, []);
          }
          roundGroups.get(round)?.push(file);
        });
        const { buildPlayerJudgeMap } = await import('../utils/scoreCalculator');
        for (const [round, files] of roundGroups) {
          if (!round) continue;
          try {
            const playerMapResult = buildPlayerJudgeMap(yamlData!, selectedYear.value, round);
            const playerCodeOrderMap = new Map(Object.keys(playerMapResult.players || {}).map((code, index) => [code, index]));
            files.sort((a, b) => {
              const orderA = playerCodeOrderMap.get(a.playerCode || '');
              const orderB = playerCodeOrderMap.get(b.playerCode || '');
              if (orderA !== undefined && orderB !== undefined && orderA !== orderB) {
                return orderA - orderB;
              }
              return a.name.localeCompare(b.name);
            });
          } catch {
            files.sort((a, b) => (a.playerCode || '').localeCompare(b.playerCode || ''));
          }
        }
        results = [];
        for (const round of roundOrder) {
          if (roundGroups.has(round)) {
            results.push(...(roundGroups.get(round) || []));
          }
        }
        const unknownRoundFiles = roundGroups.get('') || [];
        if (unknownRoundFiles.length > 0) {
          unknownRoundFiles.sort((a, b) => a.name.localeCompare(b.name));
          results.push(...unknownRoundFiles);
        }
      } catch {
        results.sort((a, b) => {
          const aIndex = roundOrder.indexOf(a.roundKey || '');
          const bIndex = roundOrder.indexOf(b.roundKey || '');
          if (aIndex !== bIndex) {
            if (aIndex === -1) return 1;
            if (bIndex === -1) return -1;
            return aIndex - bIndex;
          }
          return (a.playerCode || '').localeCompare(b.playerCode || '');
        });
      }
    } else {
      // 未选届次时，先按年份降序，再按 roundOrder 排序，每个 round 内按 playerCode 排序
      const yearGroups = new Map<number, LevelFile[]>();
      results.forEach(file => {
        const year = file.year || 0;
        if (!yearGroups.has(year)) {
          yearGroups.set(year, []);
        }
        yearGroups.get(year)!.push(file);
      });
      const sortedYears = Array.from(yearGroups.keys()).sort((a, b) => b - a); // 年份降序
      const roundOrder = ['P1', 'P2', 'I1', 'I2', 'I3', 'I4', 'G1', 'G2', 'G3', 'G4', 'Q1', 'Q2', 'Q', 'R1', 'R2', 'R3', 'R', 'S1', 'S2', 'S', 'F1', 'F2', 'F3', 'F'];
      results = [];
      for (const year of sortedYears) {
        const filesOfYear = yearGroups.get(year)!;
        // 按 round 分组
        const roundGroups = new Map<string, LevelFile[]>();
        filesOfYear.forEach(file => {
          const round = file.roundKey || '';
          if (!roundGroups.has(round)) {
            roundGroups.set(round, []);
          }
          roundGroups.get(round)!.push(file);
        });
        // 每个 round 内部排序：先按 playerCode，再按 name
        for (const files of roundGroups.values()) {
          files.sort((a: LevelFile, b: LevelFile) => {
            if (a.playerCode && b.playerCode && a.playerCode !== b.playerCode) {
              return a.playerCode.localeCompare(b.playerCode);
            }
            return a.name.localeCompare(b.name);
          });
        }
        // 按 roundOrder 排序
        for (const round of roundOrder) {
          if (roundGroups.has(round)) {
            results.push(...roundGroups.get(round)!);
          }
        }
        // 未知轮次的放最后
        const unknownRoundFiles = roundGroups.get('') || [];
        if (unknownRoundFiles.length > 0) {
          unknownRoundFiles.sort((a: LevelFile, b: LevelFile) => a.name.localeCompare(b.name));
          results.push(...unknownRoundFiles);
        }
      }
    }
    if (requestId !== searchRequestId) return;
    searchResults.value = results;
    searched.value = true;
    loading.value = false;
  }).catch(err => {
    if (requestId !== searchRequestId) return;
    error.value = err instanceof Error ? err.message : '未知错误';
    loading.value = false;
  });
}
</script>

<style scoped>
/* 组件特定样式 - 使用新的CSS类系统 */
.button-container {
  display: flex;
  justify-content: center;
  margin-top: var(--spacing-lg);
}

.form-grid {
  display: flex;
  gap: var(--spacing-lg);
  flex-wrap: wrap;
  justify-content: center;
  margin-bottom: var(--spacing-lg);
}

/* 音乐包下载按钮，与 RoundSelector 的 Wiki 链接样式保持一致 */
.music-pack-download .btn-primary {
  font-size: 14px;
  white-space: nowrap;
  min-height: 38px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.search-input-group {
  display: flex;
  width: 100%;
  align-items: stretch; /* 确保高度一致 */
}

.search-input-group .form-control {
  flex: 1;
  margin: 0;
}

.action-buttons {
  display: flex;
  gap: var(--spacing-sm);
  margin-left: auto;
}

.filename {
  font-weight: 500;
  color: var(--text-primary);
}

.search-highlight {
  background-color: #ffe58f;
  color: #1f1f1f;
  padding: 0 1px;
  border-radius: 2px;
  font-weight: 600;
}

.complete {
  color: #28a745;
  font-weight: 600;
}

.incomplete {
  color: #dc3545;
  font-weight: 600;
}

.player-code {
  display: inline-block;
  background-color: var(--primary-color);
  color: white;
  padding: 2px 6px;
  border-radius: 12px;
  font-size: 10px;
  font-weight: bold;
  margin-right: 4px;
}

.download-btn {
  padding: 4px 8px;
  background: linear-gradient(135deg, var(--primary-hover), var(--primary-color));
  color: white;
  border: none;
  border-radius: var(--radius-medium);
  cursor: pointer;
  font-size: 12px;
  font-weight: 500;
  transition: var(--transition-normal);
  white-space: nowrap;
}

.download-btn:hover {
  background: linear-gradient(135deg, var(--primary-active), var(--primary-dark));
  transform: translateY(-1px);
  box-shadow: var(--shadow-button);
}

.file-table {
  width: 100%;
  border-collapse: collapse;
  background: rgba(255, 252, 248, 0.9);
  font-size: 14px;
  backdrop-filter: blur(8px);
}

.no-result {
  text-align: center;
  margin: 32px 0;
  color: var(--text-secondary);
  font-weight: 600;
  font-size: 16px;
}

@media (min-width: 768px) {
  .table-wrapper {
    display: flex;
    justify-content: center;
    width: 100%;
  }
}

/* 移动端样式 */
@media (max-width: 768px) {
  .file-table {
    font-size: 12px;
    white-space: nowrap; /* 防止文件名换行 */
  }
}
</style>
