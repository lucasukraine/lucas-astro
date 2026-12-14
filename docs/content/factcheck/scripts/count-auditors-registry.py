#!/usr/bin/env python3
"""Підрахунок записів Реєстру аудиторів за відкритими даними data.gov.ua.

Набір: https://data.gov.ua/dataset/e018486c-5afe-4d33-89dd-5d22ad212a21
Запуск: python3 count-auditors-registry.py subjects_YYYY-MM-DD.json auditors_YYYY-MM-DD.json

Правила:
- порожній рядок, null і [] означають «не вказано»;
- право аудиту ПСІ: заповнене publicInterestDate;
- право обов'язкового аудиту: заповнене mandatoryDate АБО publicInterestDate
  (для САД із правом аудиту ПСІ набір заповнює лише друге поле);
- призупинений аудитор: заповнене suspensionDate (звіряється з isSuspended у картках САД);
- історія внесень і видалень для підрахунку не використовується: частина дат порожня.
"""
import collections, hashlib, json, sys


def load(path):
    raw = open(path, 'rb').read()
    print(f'{path.split("/")[-1]}  sha256={hashlib.sha256(raw).hexdigest()}')
    return json.loads(raw.decode('utf-8-sig'))['data']


subjects, auditors = load(sys.argv[1]), load(sys.argv[2])

ids = [s['num'] for s in subjects]
nums = [a['regNum'] for a in auditors]
print('\nДублікати реєстрових номерів: САД', len(ids) - len(set(ids)), '| аудитори', len(nums) - len(set(nums)))

pie = [s for s in subjects if s['publicInterestDate']]
mandatory_only = [s for s in subjects if s['mandatoryDate'] and not s['publicInterestDate']]
both = [s for s in subjects if s['mandatoryDate'] and s['publicInterestDate']]
firms = [s for s in subjects if s['type'] == 'Аудиторська фірма']
print('\nСАД усього:', len(subjects))
print('  аудиторські фірми:', len(firms), '| одноосібні:', len(subjects) - len(firms))
print('  право обов\'язкового аудиту:', len(pie) + len(mandatory_only), '| з них ПСІ:', len(pie), '| заповнені обидва поля:', len(both))

suspended = {a['regNum'] for a in auditors if a['suspensionDate']}
active = [a for a in auditors if not a['suspensionDate']]
print('\nАудитори усього:', len(auditors), '| з датою призупинення:', len(suspended), '| без неї:', len(active))

flags = collections.defaultdict(set)
for s in subjects:
    for group in ('auditors', 'head', 'individualFounders'):
        for person in s[group]:
            if person.get('num'):
                flags[person['num']].add(bool(person['isSuspended']))
known = {n: v for n, v in flags.items() if n in set(nums)}
agree = sum((True in v) == (n in suspended) for n, v in known.items())
print(f'  звірка suspensionDate з isSuspended у картках САД: збіг {agree} із {len(known)}')

unlinked = [a for a in active if not a['sadList']]
in_cards = {a['regNum'] for a in unlinked if a['regNum'] in flags}
full = lambda a: tuple(a[k].strip().lower() for k in ('secondName', 'firstName', 'patronymic'))
solo_names = {tuple(s['name'].strip().lower().split()[:3]) for s in subjects if s['type'] != 'Аудиторська фірма'}
solo = {a['regNum'] for a in unlinked if full(a) in solo_names}
print('  без призупинення і з порожнім полем САД:', len(unlinked))
print('    з них є в картках САД:', len(in_cards), '| збіг ПІБ з одноосібним САД:', len(solo), '| разом без повторів:', len(in_cards | solo))
print('    не пов\'язані з жодним САД у жодному з файлів:', len(unlinked) - len(in_cards | solo))
