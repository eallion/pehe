  (function () {
	'use strict';

	const modal = document.getElementById('search-modal');
	if (!modal) return;

	const modalContent = document.getElementById('modal-content');
	const closeBtn = document.getElementById('close-button');
	const searchInput = document.getElementById('search-input');
	const searchIcon = document.getElementById('path1');
	const closeIcon = document.getElementById('path2');
	const clientURL = modal.dataset.searchClient;

	const RESULTS_PER_PAGE = 20;
	const TAG_FACET = 'params.tags';
	const MAX_FILTER_CHIPS = 10;
	const RECENT_LIMIT = 5;

	let searchClient = null;
	let searchClientPromise = null;
	let selectedTags = new Set();
	let currentFacets = null;
	let currentQuery = '';
	let currentPage = 1;
	let totalResults = 0;
	let requestId = 0;
	let searchDebounceTimer = null;
	let closeTimer = null;
	let isOpen = false;
	let bodyLocked = false;
	let previousBodyOverflow = '';
	let lastFocused = null;
	let activeResultIndex = -1;
	let recentItems = null;
	let recentPromise = null;

	// 转义 HTML，搜索结果里的标题和摘要都按纯文本处理
	function escapeHTML(value) {
	  return String(value ?? '')
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
	}

	// 转义正则元字符
	function escapeRegex(value) {
	  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	}

	// 高亮查询词（中文单字也高亮）
	function highlight(text, query) {
	  const safe = escapeHTML(text);
	  const terms = (query || '')
		.replace(/"/g, ' ')
		.trim()
		.split(/\s+/)
		.filter((term) => term.length >= 2 || /[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/.test(term))
		.sort((a, b) => b.length - a.length);

	  if (!terms.length || !safe) return safe;

	  const pattern = new RegExp(`(${terms.map(escapeRegex).join('|')})`, 'gi');
	  return safe.replace(pattern, '<mark class="search-highlight">$1</mark>');
	}

	// 单例加载 Hugo 内置搜索客户端
	function loadSearchClient() {
	  if (searchClient) return Promise.resolve(searchClient);
	  if (searchClientPromise) return searchClientPromise;
	  if (!clientURL) return Promise.reject(new Error('search client is not configured'));

	  searchClientPromise = import(clientURL)
		.then(async ({ createSearch }) => {
		  searchClient = createSearch();
		  await searchClient.init();
		  return searchClient;
		})
		.catch((err) => {
		  searchClientPromise = null;
		  throw err;
		});

	  return searchClientPromise;
	}

	// 切换搜索按钮图标
	function toggleSearchIcon(open) {
	  if (searchIcon && closeIcon) {
		if (open) {
		  searchIcon.classList.add('hidden');
		  closeIcon.classList.remove('hidden');
		} else {
		  searchIcon.classList.remove('hidden');
		  closeIcon.classList.add('hidden');
		}
	  }
	}

	// 读取 URL 中的搜索状态：?q=...&tag=...&tag=...
	function readUrlState() {
	  const params = new URLSearchParams(window.location.search);
	  return {
		q: (params.get('q') || '').trim(),
		tags: params.getAll('tag').filter(Boolean)
	  };
	}

	// 把当前查询词与标签写回 URL，方便刷新/分享
	function syncUrlState() {
	  const params = new URLSearchParams(window.location.search);
	  params.delete('q');
	  params.delete('tag');
	  if (currentQuery) params.set('q', currentQuery);
	  for (const tag of selectedTags) params.append('tag', tag);

	  const url = new URL(window.location.href);
	  url.search = params.toString();
	  if (url.hash === '#search') url.hash = '';
	  const next = url.pathname + url.search + url.hash;
	  const current = window.location.pathname + window.location.search + window.location.hash;
	  if (next !== current) window.history.replaceState(null, '', next);
	}

	// 关闭弹窗时清掉搜索参数
	function clearUrlState() {
	  const url = new URL(window.location.href);
	  url.searchParams.delete('q');
	  url.searchParams.delete('tag');
	  if (url.hash === '#search') url.hash = '';
	  const next = url.pathname + url.search + url.hash;
	  const current = window.location.pathname + window.location.search + window.location.hash;
	  if (next !== current) window.history.replaceState(null, '', next);
	}

	// 打开 Modal
	function openModal() {
	  clearTimeout(closeTimer);
	  const wasOpen = isOpen;

	  if (!isOpen) {
		isOpen = true;
		if (!bodyLocked) {
		  previousBodyOverflow = document.body.style.overflow;
		  document.body.style.overflow = 'hidden';
		  bodyLocked = true;
		}
		if (!modal.contains(document.activeElement)) {
		  lastFocused = document.activeElement;
		}
	  }

	  modal.classList.remove('hidden', 'opacity-0');
	  modal.classList.add('opacity-100');
	  modalContent.classList.remove('opacity-0', 'scale-95');
	  modalContent.classList.add('opacity-100', 'scale-100');

	  toggleSearchIcon(true);
	  loadSearchClient().catch(() => {});

	  // 首次打开时从 URL 恢复搜索状态
	  if (!wasOpen && !searchInput.value.trim() && !selectedTags.size) {
		const urlState = readUrlState();
		if (urlState.q) {
		  searchInput.value = urlState.q;
		  selectedTags = new Set(urlState.tags);
		  performSearch(urlState.q, 1);
		} else if (!currentQuery) {
		  renderRecent();
		}
	  } else if (!wasOpen && !searchInput.value.trim() && !currentQuery) {
		renderRecent();
	  }

	  setTimeout(() => {
		if (isOpen) searchInput.focus();
	  }, 50);
	}

	// 关闭 Modal
	function closeModal() {
	  if (!isOpen) return;
	  isOpen = false;
	  requestId++;
	  clearTimeout(searchDebounceTimer);
	  clearUrlState();

	  modal.classList.remove('opacity-100');
	  modal.classList.add('opacity-0');
	  modalContent.classList.remove('opacity-100', 'scale-100');
	  modalContent.classList.add('opacity-0', 'scale-95');
	  toggleSearchIcon(false);

	  closeTimer = setTimeout(() => {
		if (isOpen) return;
		modal.classList.add('hidden');
		modal.classList.remove('opacity-0');
		searchInput.value = '';
		clearResults();
		if (bodyLocked) {
		  document.body.style.overflow = previousBodyOverflow;
		  bodyLocked = false;
		}
		if (lastFocused && document.contains(lastFocused) && typeof lastFocused.focus === 'function') {
		  try {
			lastFocused.focus({ preventScroll: true });
		  } catch (err) {
			lastFocused.focus();
		  }
		}
	  }, 300);
	}

	// 清除结果
	function clearResults() {
	  const resultsList = document.getElementById('search-results-list');
	  const stats = document.getElementById('search-stats');
	  const pagination = document.getElementById('search-pagination');
	  const initialPrompt = document.getElementById('search-initial-prompt');
	  const noResults = document.getElementById('search-no-results');
	  const loading = document.getElementById('search-loading');

	  if (resultsList) resultsList.innerHTML = '';
	  if (stats) stats.classList.add('hidden');
	  if (pagination) pagination.classList.add('hidden');
	  if (noResults) noResults.classList.add('hidden');
	  if (loading) loading.classList.add('hidden');
	  if (initialPrompt) initialPrompt.classList.remove('hidden');

	  currentQuery = '';
	  currentPage = 1;
	  totalResults = 0;
	  selectedTags = new Set();
	  currentFacets = null;
	  renderFilters(null);
	  setActiveResult(-1);
	  syncUrlState();
	  if (isOpen) renderRecent();
	}

	// 新鲜度权重：相关度归一化后，5% 以内的差距可以由「更新的文章」反超
	const FRESHNESS_WEIGHT = 0.05;
	// 客户端一次最多取回多少条；超过时分批取，保证重排基于完整结果集
	const RESULT_BATCH = 500;
	const MAX_TOTAL_RESULTS = 5000;

	// 取回全部命中（按页面聚合，小节片段合并到同一文章），Hugo 客户端默认只取 limit 条
	async function fetchAllResults(client, query, filters) {
	  const all = [];
	  let facets = null;
	  let offset = 0;
	  while (offset < MAX_TOTAL_RESULTS) {
		const options = { limit: RESULT_BATCH, offset, groupByPage: true };
		if (filters) options.filters = filters;
		const response = await client.search(query, options);
		if (!facets && response.facets) facets = response.facets;
		const batch = response.results || [];
		all.push(...batch);
		offset += batch.length;
		if (!batch.length || offset >= (response.total || 0)) break;
	  }
	  return { results: all, facets };
	}

	// 页面标题：优先使用面包屑最后一项，兼容按页面聚合后的结果结构
	function resultPageTitle(result) {
	  const crumbs = result.pageCrumbs || result.hierarchy || [];
	  if (crumbs.length) return crumbs[crumbs.length - 1];
	  return result.title || '';
	}

	// 结果中的最佳命中片段（未按页面聚合时就是结果本身）
	function bestHit(result) {
	  const hits = Array.isArray(result.hits) ? result.hits : null;
	  if (!hits || !hits.length) return result;
	  return hits.reduce((best, hit) => ((hit.score || 0) > (best.score || 0) ? hit : best), hits[0]);
	}

	function resultTime(result) {
	  const hit = bestHit(result);
	  const date = result.meta?.date || hit?.meta?.date || '';
	  const time = date ? Date.parse(date) : NaN;
	  return Number.isFinite(time) ? time : 0;
	}

	// 查询词：去掉引号后按空白切分，用于判断命中位置
	function queryTerms(query) {
	  return (query || '')
		.toLowerCase()
		.replace(/["“”]/g, ' ')
		.split(/\s+/)
		.filter(Boolean);
	}

	function matchesAll(text, terms) {
	  if (!text) return false;
	  return terms.every((term) => text.includes(term));
	}

	// 排序分三层：
	//   1. 标题命中：都是同一主题，相关度接近，按发布时间倒序
	//   2. 栏目/面包屑命中：同样按发布时间倒序
	//   3. 正文命中：相关度为主，分数差距在 5% 以内时由时间打破平局
	function rankResults(results, query) {
	  if (!results.length) return results;

	  const terms = queryTerms(query);
	  const topScore = Math.max(...results.map((result) => result.score || 0)) || 1;
	  const entries = results.map((result) => {
		const pageTitle = resultPageTitle(result);
		const crumbParts = [...(result.hierarchy || [])];
		for (const hit of result.hits || []) {
		  crumbParts.push(...(hit.localCrumbs || []));
		}
		const titleHit = terms.length > 0 && matchesAll(pageTitle.toLowerCase(), terms);
		const crumbHit = !titleHit && terms.length > 0 && matchesAll(crumbParts.join(' ').toLowerCase(), terms);
		return {
		  result,
		  time: resultTime(result),
		  rank: (result.score || 0) / topScore,
		  tier: titleHit ? 0 : crumbHit ? 1 : 2
		};
	  });

	  const times = entries.map((entry) => entry.time);
	  const minTime = Math.min(...times);
	  const maxTime = Math.max(...times);
	  const span = maxTime - minTime;

	  entries.sort((a, b) => {
		if (a.tier !== b.tier) return a.tier - b.tier;
		if (a.tier < 2) {
		  if (b.time !== a.time) return b.time - a.time;
		  return b.rank - a.rank;
		}
		const recencyA = span > 0 ? (a.time - minTime) / span : 0;
		const recencyB = span > 0 ? (b.time - minTime) / span : 0;
		const scoreA = a.rank + FRESHNESS_WEIGHT * recencyA;
		const scoreB = b.rank + FRESHNESS_WEIGHT * recencyB;
		if (scoreA !== scoreB) return scoreB - scoreA;
		return b.rank - a.rank;
	  });

	  return entries.map((entry) => entry.result);
	}

	// 执行搜索
	async function performSearch(query, page) {
	  const id = ++requestId;
	  const loading = document.getElementById('search-loading');
	  const initialPrompt = document.getElementById('search-initial-prompt');
	  const noResults = document.getElementById('search-no-results');
	  const stats = document.getElementById('search-stats');
	  const resultsList = document.getElementById('search-results-list');
	  const pagination = document.getElementById('search-pagination');

	  if (initialPrompt) initialPrompt.classList.add('hidden');
	  if (noResults) noResults.classList.add('hidden');
	  if (pagination) pagination.classList.add('hidden');
	  if (stats) stats.classList.add('hidden');
	  if (resultsList) resultsList.innerHTML = '';
	  if (loading) loading.classList.remove('hidden');
	  setActiveResult(-1);

	  try {
		const client = await loadSearchClient();
		if (id !== requestId) return;

		const filters = selectedTags.size ? { [TAG_FACET]: Array.from(selectedTags) } : undefined;
		const startTime = performance.now();
		const { results: allResults, facets } = await fetchAllResults(client, query, filters);
		const ranked = rankResults(allResults, query);
		const duration = Math.round(performance.now() - startTime);

		if (id !== requestId) return;
		if (loading) loading.classList.add('hidden');

		currentQuery = query;
		currentPage = page;
		totalResults = ranked.length;
		if (!filters && facets) currentFacets = facets;
		renderFilters(currentFacets || facets);
		syncUrlState();

		if (!totalResults) {
		  const hint = document.getElementById('search-no-results-hint');
		  const clearFilter = document.getElementById('search-no-results-clear');
		  const hasFilters = selectedTags.size > 0;
		  if (hint) hint.textContent = hasFilters ? '当前标签筛选下没有匹配的文章' : '请尝试其他搜索词';
		  if (clearFilter) clearFilter.classList.toggle('hidden', !hasFilters);
		  if (noResults) noResults.classList.remove('hidden');
		  return;
		}

		if (stats) {
		  stats.textContent = `找到 ${totalResults} 篇 · ${duration}ms`;
		  stats.classList.remove('hidden');
		}

		const pageStart = (page - 1) * RESULTS_PER_PAGE;
		renderResults(ranked.slice(pageStart, pageStart + RESULTS_PER_PAGE), query);
		renderPagination();
	  } catch (err) {
		if (id !== requestId) return;
		if (loading) loading.classList.add('hidden');
		if (resultsList) {
		  resultsList.innerHTML = '<div class="p-6 text-red-500 text-sm">搜索出错，请重试</div>';
		}
	  }
	}

	// 渲染当前页搜索结果
	function renderResults(results, query) {
	  const resultsList = document.getElementById('search-results-list');
	  if (!resultsList) return;

	  resultsList.innerHTML = '';
	  setActiveResult(-1);
	  results.forEach((data, index) => {
		const itemNode = renderResultItem(data, query, index);
		if (itemNode) {
		  resultsList.appendChild(itemNode);
		}
	  });
	}

	// 渲染分页导航
	function renderPagination() {
	  const pagination = document.getElementById('search-pagination');
	  const paginationContainer = pagination ? pagination.querySelector('.flex') : null;
	  if (!pagination || !paginationContainer) return;

	  const totalPages = Math.ceil(totalResults / RESULTS_PER_PAGE);
	  if (totalPages <= 1) {
		pagination.classList.add('hidden');
		return;
	  }

	  pagination.classList.remove('hidden');
	  paginationContainer.innerHTML = '';

	  // 上一页按钮
	  const prevBtn = document.createElement('button');
	  prevBtn.className = `inline-flex items-center justify-center w-10 h-10 rounded-full border ${currentPage > 1 ? 'border-zinc-300 dark:border-bg-dimmed-primary hover:bg-zinc-100 dark:hover:bg-bg-dimmed-secondary cursor-pointer' : 'border-zinc-200 dark:border-bg-dimmed-primary text-zinc-400 dark:text-text-dimmed-primary cursor-not-allowed'}`;
	  prevBtn.disabled = currentPage === 1;
	  prevBtn.setAttribute('aria-label', '上一页');
	  prevBtn.onclick = () => goToPage(currentPage - 1);
	  prevBtn.innerHTML = `
		<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
		  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"></path>
		</svg>
	  `;
	  paginationContainer.appendChild(prevBtn);

	  // 页码显示
	  const pageSpan = document.createElement('span');
	  pageSpan.className = 'px-4 py-2 text-sm text-zinc-600 dark:text-text-dimmed-primary';
	  pageSpan.textContent = `${currentPage} / ${totalPages}`;
	  paginationContainer.appendChild(pageSpan);

	  // 下一页按钮
	  const nextBtn = document.createElement('button');
	  nextBtn.className = `inline-flex items-center justify-center w-10 h-10 rounded-full border ${currentPage < totalPages ? 'border-zinc-300 dark:border-bg-dimmed-primary hover:bg-zinc-100 dark:hover:bg-bg-dimmed-secondary cursor-pointer' : 'border-zinc-200 dark:border-bg-dimmed-primary text-zinc-400 dark:text-text-dimmed-primary cursor-not-allowed'}`;
	  nextBtn.disabled = currentPage === totalPages;
	  nextBtn.setAttribute('aria-label', '下一页');
	  nextBtn.onclick = () => goToPage(currentPage + 1);
	  nextBtn.innerHTML = `
		<svg class="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
		  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"></path>
		</svg>
	  `;
	  paginationContainer.appendChild(nextBtn);
	}

	function goToPage(page) {
	  const totalPages = Math.ceil(totalResults / RESULTS_PER_PAGE);
	  if (page < 1 || page > totalPages || page === currentPage) return;

	  const resultsContainer = document.getElementById('search-results-container');
	  if (resultsContainer) {
		resultsContainer.scrollTop = 0;
	  }

	  performSearch(currentQuery, page);
	}

	// 渲染标签筛选条（多选，OR 关系）
	function renderFilters(facets) {
	  const container = document.getElementById('search-filters');
	  if (!container) return;

	  const counts = facets && facets[TAG_FACET];
	  if (!counts) {
		container.classList.add('hidden');
		container.innerHTML = '';
		return;
	  }

	  const previousList = container.querySelector('[data-filter-list]');
	  const previousScroll = previousList ? previousList.scrollLeft : 0;

	  let entries = Object.entries(counts).filter(([, count]) => count > 0);
	  for (const tag of selectedTags) {
		if (!counts[tag] && !entries.some(([name]) => name === tag)) {
		  entries.push([tag, 0]);
		}
	  }
	  entries.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-Hans-CN'));

	  if (entries.length > MAX_FILTER_CHIPS) {
		const top = entries.slice(0, MAX_FILTER_CHIPS);
		const selectedEntries = entries.filter(([tag]) => selectedTags.has(tag) && !top.some(([name]) => name === tag));
		entries = top.concat(selectedEntries);
	  }

	  if (!entries.length) {
		container.classList.add('hidden');
		container.innerHTML = '';
		return;
	  }

	  container.innerHTML = '';
	  container.className = 'shrink-0 border-b border-gray-100 dark:border-border-dimmed-subtle px-4 md:px-6 py-3 flex items-center gap-3';

	  const label = document.createElement('span');
	  label.className = 'text-xs text-zinc-400 dark:text-text-dimmed-primary shrink-0';
	  label.textContent = '标签';
	  container.appendChild(label);

	  const list = document.createElement('div');
	  list.dataset.filterList = '';
	  list.className = 'flex min-w-0 flex-1 items-center gap-2 overflow-x-auto md:flex-wrap md:overflow-visible [scrollbar-width:none] [&::-webkit-scrollbar]:hidden';

	  for (const [tag, count] of entries) {
		const button = document.createElement('button');
		button.type = 'button';
		const isSelected = selectedTags.has(tag);
		button.className = 'inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs transition-colors cursor-pointer';
		if (isSelected) {
		  button.className += ' border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-900';
		} else {
		  button.className += ' border-zinc-200 text-zinc-600 hover:border-zinc-400 hover:text-zinc-900 dark:border-border-dimmed-subtle dark:text-text-dimmed-secondary dark:hover:text-text-dimmed-primary';
		}
		button.setAttribute('aria-pressed', String(isSelected));
		button.textContent = count > 0 ? `${tag} ${count}` : tag;
		button.addEventListener('click', () => {
		  if (selectedTags.has(tag)) selectedTags.delete(tag);
		  else selectedTags.add(tag);
		  renderFilters(currentFacets || facets);
		  performSearch(currentQuery, 1);
		});
		list.appendChild(button);
	  }

	  if (selectedTags.size > 0) {
		const clear = document.createElement('button');
		clear.type = 'button';
		clear.className = 'inline-flex shrink-0 items-center rounded-full px-3 py-1 text-xs text-zinc-500 hover:text-zinc-900 dark:text-text-dimmed-secondary dark:hover:text-text-dimmed-primary underline underline-offset-2 transition-colors cursor-pointer';
		clear.textContent = '清除筛选';
		clear.setAttribute('aria-label', '清除标签筛选');
		clear.addEventListener('click', () => {
		  selectedTags.clear();
		  renderFilters(currentFacets || facets);
		  performSearch(currentQuery, 1);
		});
		list.appendChild(clear);
	  }

	  container.appendChild(list);
	  list.scrollLeft = previousScroll;
	}

	// 渲染单个结果项
	function renderResultItem(data, query, index) {
	  try {
		const hit = bestHit(data);
		const title = resultPageTitle(data) || data.url || '未命名页面';
		const snippet = hit?.snippet || '点击查看详情...';

		// 日期来自 search-meta hook；缺失时降级为父级面包屑和命中的小节标题
		const date = data.meta?.date || hit?.meta?.date || '';
		const section = Array.isArray(hit?.localCrumbs) && hit.localCrumbs.length
		  ? hit.localCrumbs.join(' › ').replace(/^#\s*/, '')
		  : '';
		let metaText = date ? date.replace(/-/g, '/') : '';
		if (section) metaText = metaText ? `${metaText} · ${section}` : section;
		if (!metaText && Array.isArray(data.hierarchy) && data.hierarchy.length > 1) {
		  metaText = data.hierarchy.slice(0, -1).join(' › ');
		}
		const metaLine = metaText
		  ? `<p class="text-sm text-blue-600 mb-2">${escapeHTML(metaText)}</p>`
		  : '';

		const resultItem = document.createElement('a');
		resultItem.href = hit?.url || data.url;
		resultItem.id = `search-result-${index}`;
		resultItem.dataset.resultIndex = String(index);
		resultItem.className = 'search-result-item block p-4 md:p-6 hover:bg-gray-50 dark:hover:bg-bg-dimmed-secondary active:bg-gray-100 dark:active:bg-bg-dimmed-secondary transition-colors';
		resultItem.setAttribute('target', '_blank');
		resultItem.onclick = () => closeModal();
		resultItem.addEventListener('mouseenter', () => setActiveResult(index));

		resultItem.innerHTML = `
		  <div class="mb-2">
			<h3 class="text-base font-medium text-gray-900 dark:text-text-dimmed-primary mb-1">
			  ${highlight(title, query)}
			</h3>
			${metaLine}
		  </div>
		  <p class="text-sm text-gray-600 dark:text-text-dimmed-secondary line-clamp-2">
			${highlight(snippet, query)}
		  </p>
		`;

		return resultItem;
	  } catch (error) {
		return null;
	  }
	}

	// 键盘导航：高亮/取消高亮结果项
	function getResultItems() {
	  return Array.from(document.querySelectorAll('#search-results-list .search-result-item'));
	}

	function setActiveResult(index) {
	  const items = getResultItems();
	  if (activeResultIndex >= 0 && items[activeResultIndex]) {
		items[activeResultIndex].classList.remove('search-result-active');
		items[activeResultIndex].removeAttribute('aria-current');
	  }
	  activeResultIndex = index;
	  if (index >= 0 && items[index]) {
		items[index].classList.add('search-result-active');
		items[index].setAttribute('aria-current', 'true');
		searchInput.setAttribute('aria-activedescendant', items[index].id);
		const container = document.getElementById('search-results-container');
		if (container) {
		  const itemRect = items[index].getBoundingClientRect();
		  const containerRect = container.getBoundingClientRect();
		  if (itemRect.top < containerRect.top) {
			container.scrollTop -= containerRect.top - itemRect.top + 8;
		  } else if (itemRect.bottom > containerRect.bottom) {
			container.scrollTop += itemRect.bottom - containerRect.bottom + 8;
		  }
		}
	  } else {
		searchInput.removeAttribute('aria-activedescendant');
	  }
	}

	// 空状态展示最近更新
	function renderRecentList(items) {
	  const initialPrompt = document.getElementById('search-initial-prompt');
	  const recent = document.getElementById('search-recent');
	  const recentList = document.getElementById('search-recent-list');
	  const fallback = document.getElementById('search-initial-fallback');
	  if (!initialPrompt || !recent || !recentList || !fallback) return;
	  if (searchInput.value.trim() || initialPrompt.classList.contains('hidden')) return;

	  if (!items.length) {
		recent.classList.add('hidden');
		fallback.classList.remove('hidden');
		return;
	  }

	  recentList.innerHTML = items.map((item) => {
		const date = item.date ? item.date.replace(/-/g, '/') : '';
		return `<a href="${escapeHTML(item.url)}" class="search-recent-item flex items-baseline justify-between gap-4 py-3 text-left text-sm text-zinc-700 hover:text-zinc-900 dark:text-text-dimmed-secondary dark:hover:text-text-dimmed-primary transition-colors">
			<span class="min-w-0 truncate font-medium">${escapeHTML(item.title)}</span>
			${date ? `<span class="shrink-0 text-xs text-zinc-400 dark:text-text-dimmed-primary tabular-nums">${escapeHTML(date)}</span>` : ''}
		</a>`;
	  }).join('');

	  recent.classList.remove('hidden');
	  fallback.classList.add('hidden');
	}

	function loadRecent() {
	  if (recentItems) return Promise.resolve(recentItems);
	  if (recentPromise) return recentPromise;
	  recentPromise = (async () => {
		const client = await loadSearchClient();
		const response = await client.list({ limit: 300, groupByPage: true });
		const items = (response.results || [])
		  .map((result) => ({
			url: result.url,
			title: resultPageTitle(result),
			date: result.meta?.date || ''
		  }))
		  .filter((item) => item.url && item.title && item.date)
		  .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
		  .slice(0, RECENT_LIMIT);
		recentItems = items;
		return items;
	  })().catch(() => {
		recentItems = [];
		return recentItems;
	  });
	  return recentPromise;
	}

	function renderRecent() {
	  if (recentItems) {
		renderRecentList(recentItems);
		return;
	  }
	  loadRecent().then((items) => {
		if (isOpen) renderRecentList(items);
	  }).catch(() => {});
	}

	// 输入防抖
	function handleSearchInput(query) {
	  clearTimeout(searchDebounceTimer);
	  requestId++;

	  const trimmedQuery = query.trim();
	  selectedTags = new Set();
	  currentFacets = null;
	  renderFilters(null);
	  setActiveResult(-1);
	  if (!trimmedQuery) {
		clearResults();
		return;
	  }

	  searchDebounceTimer = setTimeout(() => {
		performSearch(trimmedQuery, 1);
	  }, 250);
	}

	function isEditableTarget(target) {
	  if (!target || !(target instanceof Element)) return false;
	  const tag = target.tagName;
	  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
	}

	// 让 Tab 焦点留在弹窗内
	function trapFocus(event) {
	  const selector = 'a[href], button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])';
	  const focusables = Array.from(modalContent.querySelectorAll(selector))
		.filter((el) => el.offsetParent !== null && !el.classList.contains('hidden'));
	  if (!focusables.length) return;
	  const first = focusables[0];
	  const last = focusables[focusables.length - 1];
	  const active = document.activeElement;
	  if (event.shiftKey) {
		if (active === first || !modalContent.contains(active)) {
		  event.preventDefault();
		  last.focus();
		}
	  } else if (active === last) {
		event.preventDefault();
		first.focus();
	  }
	}

	// 支持任意搜索触发器（导航栏搜索图标、菜单文本链接、以及 URL Hash）
	const SEARCH_TRIGGER_SELECTOR = '[data-target="search-bar"], a[href="/search"], a[href="/search/"], a[href="#search"], a[href="/搜索"], a[href="/搜索/"], a[href*="%E6%90%9C%E7%B4%A2"]';

	document.addEventListener('click', (e) => {
	  const trigger = e.target.closest(SEARCH_TRIGGER_SELECTOR);
	  if (trigger) {
		e.preventDefault();
		// 若移动端菜单处于展开状态，点击搜索链接后自动收起菜单
		const mobileMenu = document.getElementById('menu-bar');
		if (mobileMenu && !mobileMenu.classList.contains('hidden')) {
		  mobileMenu.classList.add('hidden');
		  mobileMenu.classList.remove('block');
		  const menuToggle = document.querySelector('.toggle-button[data-target~="menu-bar"]');
		  if (menuToggle) menuToggle.setAttribute('aria-expanded', 'false');
		}
		if (!isOpen) {
		  openModal();
		} else {
		  closeModal();
		}
	  }
	});

	// 鼠标悬停任意搜索触发器时提前预加载
	document.addEventListener('mouseover', (e) => {
	  if (e.target.closest(SEARCH_TRIGGER_SELECTOR)) {
		loadSearchClient().catch(() => {});
	  }
	}, { passive: true });

	// 支持 URL Hash 自动触发（如访问 #search 或点击 hash 链接）
	if (window.location.hash === '#search') {
	  openModal();
	} else if (readUrlState().q) {
	  openModal();
	}
	window.addEventListener('hashchange', () => {
	  if (window.location.hash === '#search') {
		openModal();
	  }
	});

	// 挂载全局 API 供自定义脚本或链接调用
	window.openSearchModal = openModal;
	window.closeSearchModal = closeModal;
	window.toggleSearchModal = () => {
	  if (!isOpen) openModal();
	  else closeModal();
	};

	if (closeBtn) {
	  closeBtn.addEventListener('click', (e) => {
		e.preventDefault();
		e.stopPropagation();
		closeModal();
	  });
	}

	if (searchInput) {
	  searchInput.addEventListener('input', (e) => {
		handleSearchInput(e.target.value);
	  });
	}

	const noResultsClear = document.getElementById('search-no-results-clear');
	if (noResultsClear) {
	  noResultsClear.addEventListener('click', () => {
		selectedTags.clear();
		renderFilters(currentFacets);
		performSearch(currentQuery, 1);
	  });
	}

	// 全局键盘快捷键：Ctrl/Cmd+K 开关；/ 打开；ESC 关闭；上下键选择结果、Enter 打开
	document.addEventListener('keydown', (e) => {
	  const mod = e.ctrlKey || e.metaKey;
	  if (mod && e.key.toLowerCase() === 'k') {
		e.preventDefault();
		if (isOpen) closeModal();
		else openModal();
		return;
	  }

	  if (e.key === '/' && !isOpen && !isEditableTarget(e.target)) {
		e.preventDefault();
		openModal();
		return;
	  }

	  if (!isOpen) return;

	  if (e.key === 'Escape') {
		e.preventDefault();
		closeModal();
		return;
	  }

	  if (e.key === 'Tab') {
		trapFocus(e);
		return;
	  }

	  if (e.target === searchInput && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter')) {
		const items = getResultItems();
		if (!items.length) return;
		if (e.key === 'ArrowDown') {
		  e.preventDefault();
		  setActiveResult(Math.min(activeResultIndex + 1, items.length - 1));
		} else if (e.key === 'ArrowUp') {
		  e.preventDefault();
		  if (activeResultIndex <= 0) setActiveResult(-1);
		  else setActiveResult(activeResultIndex - 1);
		} else if (e.key === 'Enter' && activeResultIndex >= 0 && items[activeResultIndex]) {
		  e.preventDefault();
		  items[activeResultIndex].click();
		}
	  }
	});

	// 点击背景关闭 Modal
	modal.addEventListener('click', (e) => {
	  if (e.target === modal) {
		e.preventDefault();
		closeModal();
	  }
	});

	if (modalContent) {
	  modalContent.addEventListener('click', (e) => {
		e.stopPropagation();
	  });
	}

  })();
