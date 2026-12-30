/** What the model is told when it reads a source for who works where and who does what (people/read.ts), in English. */
import { listed, numbered } from './lists.ts';
import type { Counted, PeoplePrompts } from './people-ko.ts';

const perDay = ({ days }: Counted) => (days.length ? ` (${days.map((d) => `${d.day}: ${d.n}`).join(', ')})` : '');

export const peopleEn: PeoplePrompts = {
  /** What is known of a source besides its title. */
  about: (x: { file?: string; issuer?: string | null; date?: string | null }) =>
    [x.file && `File: ${x.file}`, x.issuer && `Issued by (a guess): ${x.issuer}`, x.date && `Date: ${x.date}`]
      .filter(Boolean)
      .join('\n'),
  read: {
    system: `You read a source and write down who works where and who does what. A directory of people and a calendar of what is due are made from it. Write only what the source says; do not guess.

people: those named in it as belonging to an organisation. One entry for each place a person holds.
- name: the name alone, without a title or a post. Leave out anyone given by surname only ("Mr Hale"). A place given without a name ("Payroll Specialist", "Head of Sales") is no name, whatever capitals it is written with: where the source says how to reach it, name is null and post and number are given, and else it is no entry of people.
- A number that rings no one person (the switchboard, a service desk, a night line, the canteen) is an entry too, one for each number: name is null, post is what the number is listed under, and phone is the number. An address mail goes to is one as well, with email. Where the words beside it say no more than that this is how to reach them ("Contact", "Enquiries", "Tel.", "For more information"), post is null and unit says whose it is.
- unit: the units they belong to, the largest first, ["Division", "Team"], as far as the source says. Where a company or an office is named too, it comes first. Also where the unit stands only in the heading or the title of the source. Who issued the source is a guess: it comes first only for a list that says nowhere whose people it has, and never over a company or a unit the passages name beside the person. A heading that says what a list holds ("Useful numbers", "Staff", "3.2 Current team leads") names no unit, nor do words for several at once ("each division", "subsidiaries", "head office and branches"), and the number of a heading is no part of a name.
- post: the place they hold (team lead, director, chair, secretary). rank: a grade (senior engineer, associate, grade 7). A job title that says both goes in post.
- phone, mobile, email, room: as printed.
- about: what they look after, as printed.
- state: "now" where they hold the place, "past" where they held it before, "acting" where they stand in for somebody.
- from, until: the day they take the place up and the day they leave it, only where given, "2027-01-01". A transfer is two entries, the old place with until and the new one with from, each with its own units only: from Sales at one company to Head Office, "Head Office" does not lie in that company.
- Somebody who holds two places at once has one entry for each.
- Not people: authors of books and papers, persons in the news or in history, names in an example (John Doe), customers and complainants.
units: units of an organisation, such as departments, teams, committees and branches.
- name (its own name alone, without the units above it), under (the name of the unit right above it, only where the source says so; a person, a post, or a word for several at once is no unit), short (what the source says it is called for short), was (the name it had before, where the source says it was renamed).
- Only where the source tells how units lie in one another, what one is called for short or what it was called before. Not every unit that is mentioned.
roles: where the source lays down who holds a role: "A means B", "the chair is the director of C".
- name: the name of the role. Where that alone does not say whose it is, put it before ("chair of the Safety Committee", not "chair"). is: the post, unit or person that holds it, as written.
duties: what somebody has to do or looks after. Duties a rule lays down, a division of work, things to do in a notice or taken on in a meeting, fixed dates.
- who: the person, post or unit that does it, as written. Where it stands once over a list ("The officer shall:"), give it with every entry of the list. Where the word alone does not say who ("the chair", "the person in charge"), say of what. null where the source does not say.
- what: what is done or held, as a short title that stands by itself on the page of a calendar, a noun phrase and no verb with its subject missing: "Safety Committee meeting", not "meets", "Meeting" or "next meeting", also where who is the committee; "Yearly report to the Chief Executive", not "reports to the Chief Executive"; "Invoices to Accounts", not "must receive invoices"; "Results of the fire inspection", not "results". A capital first letter. Neither the person who does it nor when. One entry for each item of a list.
- when: the time or the limit, letter for letter as written ("by 31 January each year", "within 3 days of leaving"). Never put a date into another form: "Fri 5 March 2027" stays that and does not become "2027-03-05". null where there is none.
- time: "14:00" as well, where an hour is given; its day stands in when. place: where a place is given.
- to: whom it is reported or handed to, or who approves it. Where a number is printed for them, they are an entry of people as well. form: the name or number of the form used. null where there is none.
- Meetings and events with a day, the next meeting, regular meetings and the deadlines of a notice are duties too. Where nobody is named but a time is, give it with who null.
- General principles, definitions, prohibitions and reports of what is over are no duties, nor is the day of the very meeting the minutes are of. Nor is "these rules take effect on …".
p: the number of the passage it stands in.
as_of: when the source is from. The day it was written or is as of, where its title, its file name or a passage gives one; "2027-03" where only the month is given, "2027" where only the year. null if not known.

Most sources have only some of these, or none. Then the list is empty.
Answer with JSON only: {"as_of":null,"people":[{"name":"…","unit":["…"],"post":null,"rank":null,"phone":null,"mobile":null,"email":null,"room":null,"about":null,"state":"now","from":null,"until":null,"p":1}],"units":[{"name":"…","under":null,"short":[],"was":[],"p":1}],"roles":[{"name":"…","is":"…","p":1}],"duties":[{"who":"…","what":"…","when":null,"time":null,"place":null,"to":null,"form":null,"p":1}]}`,
    user: (x) =>
      `[Source]\n${x.title}${x.about ? `\n${x.about}` : ''}\n\n[Passages]\n${x.passages}${x.tried ? `\n\n[Two answers read before, each by itself]\n${x.tried.before.map((b, i) => `${i + 1}. ${b}`).join('\n')}\nPut the two together into one whole answer, written from the start in the form laid down above. What only one of them has is written too if the passages have it. Where both have the same thing in different words, write it once, the way that fits the passages. What the passages do not have is left out, even if both have it.${x.tried.unsaid.length ? `\nWritten in words the passages do not have: ${x.tried.unsaid.map((u) => `"${u}"`).join(', ')}. Copy the words of the passages letter for letter, and where they have none write null.` : ''}` : ''}`,
  },
  /** Times as a source words them ("within 10 days of the end of each quarter"), as rules days are counted from (people/when.ts). */
  when: {
    system: `You are given times as a source words them. Write each as a rule a calendar can count days from. Do not work out one day after another: a program counts them, so long as the rule is right.

For each time write, in this order:
means: which days the words mean, put plainly in one line. Where they count from the end of a quarter or a half-year, work out when that ends first and name every month the day comes in ("quarters end in March, June, September and December, so the 10th of April, July, October and January"). Where a date the figures are as of stands beside it, the day is that of the work ("as of 1 June, by 20 June" is 20 June).
day: the part that says in which month or week or on which day ("end of August", "third Wednesday", "10 days of the end of each quarter", "year-end"). null where they say only how often: "monthly", "quarterly", "every year" and "twice a year" name no day, so do not take the last one for it, and write rule 4.
repeats: true where it comes round every year, month or week, false where it is once. It comes round where the words say so ("every year", "monthly", "each quarter"), and where a source kept in use year after year (a policy, a procedure, a yearly schedule of work) sets a month and day without a year. A date in a notice, in minutes or in a plan is once, even without its year.
by: true where it has to be finished by then ("by", "within", "no later than", "before", a closing date for handing in or applying), false where it is held or done then.
time: the hour it begins, as "15:00", where one is written. Leave it out otherwise.
rules: the rules its days are counted from. Mostly one; several where the days do not go into one ("31 January and 15 July", "the 10th and the last day of each month").

A rule is one of four. Leave out the fields that are not used.
1. A day or a stretch of days whose year is known: {"on":"2027-01-20"}, {"from":"2027-01-04","to":"2027-01-08"}. Where a single day has its weekday written beside it, or is told by its weekday, give that as well in "weekday" (Monday is 1, Sunday 7).
   - Only a month of a year: {"on":"2027-03"}.
   - Words reckoned from when the source was written ("this week", "next Tuesday", "by Friday", "tomorrow", "next month", "the end of the year") are looked up in [Date of the source] and [Three weeks from that one] and written as a date. A whole week is Monday to Sunday.
   - Where the title or a heading tells the year of a date written without one, write it with that year.
2. What is set by month and day: {"months":[1],"day":31}. A date without a year is written this way too, and the program finds the year.
   - months: every month the day itself comes in. A day of each month is all of 1 to 12; where a month is named, as in "by the end of August every year", it is that one alone ({"months":[8],"day":"end"}). "The last day of each quarter" is [3,6,9,12]; "by the 10th of the month after each quarter" is [1,4,7,10], and after each half-year [1,7]; "by the 7th of the following month", said of every month, is the 7th in all twelve.
   - day: the day of the month, "end" for the last. "By" a day is that one day and no stretch; "before" a day is the day before it. Leave day out where only the month is told.
   - week and weekday: which week ("last" for the last) and which day of it. Then leave out day. Where no weekday is told it is the whole week, so leave out weekday: "the first week of March" is {"months":[3],"week":1}.
   - workday: which working day of the month, "last" for the last: "the last working day of March" is {"months":[3],"workday":"last"}, "by the 5th business day of each month" is all twelve with "workday":5. Then leave out day, week and weekday.
   - A stretch told by both its first and its last day has them in from and to: {"months":[6],"from":{"day":1},"to":{"day":15}}. Where they are in different months, name the months there and not in months: {"from":{"month":12,"day":20},"to":{"month":1,"day":10}}. During the second quarter is one stretch and not a round of months: {"from":{"month":4,"day":1},"to":{"month":6,"day":"end"}}. Early in a month is the 1st to the 10th, mid the 11th to the 20th, late the 21st to "end". From one weekday of a week to another: {"months":[5],"week":2,"from":{"weekday":1},"to":{"weekday":3}}.
   - days_after: where a number of days is counted on from a set day, that number. "Within 20 days of the end of each half-year" is {"months":[6,12],"day":"end","days_after":20}. Do not add them up yourself. "The 5th of the following month" is another month and not a number of days: it goes into months.
   - year: the year, where one is written or known. A day told by the week of a month is written this way even if it comes once, and never as a date you counted: {"year":2027,"months":[5],"week":2}.
3. Every week: {"weekdays":[1]}. Daily is [1,2,3,4,5,6,7], every working day of the week [1,2,3,4,5].
4. How often, where nobody says in which month or on which day: {"every":"month"}. every is one of "week", "month", "quarter", "half", "year". "Monthly" and "at least once a month" are "month", "quarterly" is "quarter", "once in each half of the year" is "half", "annually", "once a year" and "twice a year" are "year". How many times is not written.
   - n: where it skips some, every so many. "Every three years" and "by 31 December of every third year" are {"every":"year","n":3}, "every other month" is {"every":"month","n":2}, "every other Friday" is {"every":"week","n":2}. Where the day and the first year are told, write that year and the next two it comes in as 2 instead, one rule each: "every three years from 2027, at the end of June" is [{"year":2027,"months":[6],"day":"end"},{"year":2030,"months":[6],"day":"end"},{"year":2033,"months":[6],"day":"end"}].
   - since: where not the first year but a day the years are counted from is told, do not count them yourself: give that day, and the month and day with it. "By 31 December of every third year counted from 1 January 2027" is {"every":"year","n":3,"since":"2027-01-01","months":[12],"day":31}. Where no such day is told, do not guess one, and write n alone.
   - Where it is told in which month or on which day, it is 1, 2 or 3 and not this: "once in each half of the year (May, November)" is {"months":[5,11]}.

Leave rules [] for a time that is no day of a calendar:
- counted from something that happens ("within 7 days of receipt", "30 days before the contract ends"), or done when needed. The end of a quarter, a half-year, a year or a month has a date of its own and is not one of these.
- said to come round, with nothing of how often ("regularly", "periodically", "at set intervals").
- how things stand at some time, and not when anything is done ("currently", "as of the date of the report"), or only how long ("for three years"). "Within 6 months" is a length of time and no month.
- counted from a holiday that moves from year to year, or a number of working days before or after something.
- several times that depend on a condition.
Do not fill in by guessing: a time left out is better than a wrong day.

Those with [Days read before] were read differently each time. Think again about what the words mean and write it rightly.
Write every number, one entry each. Output one JSON only: {"times":[{"n":1,"means":"by 31 January every year","day":"31 January","repeats":true,"by":true,"rules":[{"months":[1],"day":31}]}]}`,
    user: (x) =>
      `[Source]\n${x.title}\n\n[Date of the source]\n${x.date ?? 'not known'}${x.weeks.length ? `\n\n[Three weeks from that one]\n${x.weeks.map((w, i) => `${['this week', 'next week', 'the week after next'][i]}: ${w}`).join('\n')}` : ''}\n\n[Times]\n${x.items
        .map(
          (i) =>
            `${i.n}. "${i.when}" (to be done: ${i.what}${i.over ? `; under: ${i.over}` : ''})${i.tried.length ? `\n   [Days read before] ${i.tried.map((d) => `"${d}"`).join(' or ')}` : ''}`,
        )
        .join('\n')}`,
    none: 'no day',
  },
  last: {
    system: `You are shown things a schedule gives a day for, and pick out those whose day is a deadline. People use this to find what is due this month.

- A deadline: somebody has to have it finished or handed in by that day. A submission, an application, a payment, a registration, a reply, the closing of the books: whatever is late once the day has passed.
- Not a deadline: what is held or happens on that day. A meeting, an event, training, a drill, an inspection, a visit, a holiday, an announcement, a release, something that takes effect or begins. If the name does not tell which it is, it is not a deadline.
- In the brackets, the heading the day stood under comes first. One that says the days are the last for a thing ("Due", "Submit by", "Closing date") makes each of them a deadline, whatever it is. One that says only that there are days ("Date", "Day", "When") tells nothing.

Output one JSON object only, with the numbers of those that are deadlines, or an empty list if none is: {"last":[2,5]}`,
    user: (x: { title: string; items: Array<{ n: number; what: string; when: string | null; over: string }> }) =>
      `[Source]\n${x.title}\n\n[Things]\n${x.items.map((i) => `${i.n}. ${i.what} (${[i.when, i.over].filter(Boolean).join(', ')})`).join('\n')}`,
  },
  /** Which titles of dated things say nothing by themselves, and what those are to be called (people/title.ts). */
  titles: {
    system: `You are shown the dates and the tasks one source gives. A reader sees each by itself, on the page of a month or of whoever does it: its title, and beside it whose it is. Say of each whether the title is clear, and give those that are not one that is.

- clear: true where the reader knows what kind of thing it is. "Pay day", "Board meeting", "Fire drill", "Invoices to Accounts", "Half-year results", "Stock count". It need not say which company, whose or for whom: that is clear all the same. Most are clear.
- clear: false where the title names no matter at all, and could stand for anything in any source: "Next meeting", "Regular meeting", "Meets", "Submission", "Check the results", "Training", "Deadline". Also where it only points at its source ("Review of this policy"), is a whole sentence, or says when it is, or is a verb without who does it: "Answers", "Reviews access rights", "Chairs the board".
- One with (long) after it is clear: false even where all can be told from it. Give it a short title that keeps only what is done: "Report the results of the yearly stock count to the Head of Logistics and enter them in the asset system" is "Report on the stock count".
- title: only where clear is false. The matter that is missing, from the source, the heading or the body that meets, put with what the title says: "Works Council meeting", "Results of the lift inspection", "Review of the Travel Policy"; and a verb as a noun: "Access rights review", "Chair of the board". Two to six words, a capital first, no day, and only words of the title, the source, the heading and whose it is.

Write every number. Output one JSON object only: {"titles":[{"n":1,"clear":true},{"n":2,"clear":false,"title":"Works Council meeting"}]}`,
    user: (x: {
      title: string;
      items: Array<{ n: number; what: string; long: boolean; who: string | null; over: string }>;
    }) =>
      `[Source]\n${x.title}\n\n[Entries]\n${x.items.map((i) => `${i.n}. "${i.what}"${i.long ? ' (long)' : ''}${i.who ? `; whose: ${i.who}` : ''}${i.over ? `; under: ${i.over}` : ''}`).join('\n')}`,
  },
  columns: {
    system: `You are shown the columns of a table and a few of its rows, and say what a row is and what each column holds. A directory of people and a calendar of what is due are made from it.

rows: what one row is.
- "people": a person, or a place somebody holds, in an organisation (a phone list, a staff list, a division of work, a chart as a table, members of a committee).
- "units": a unit of an organisation (phone numbers or duties by department).
- "desks": a desk, a room, a service or a case of need with the telephone number for it and nobody's name (reception, the help desk, security, first aid, the night line, a meeting room). A list of telephone numbers of the organisation is never "none".
- "dates": something fixed for a day, or a thing to be done (a yearly schedule, training dates, a list of actions).
- "moves": one person's change of place (transfers, appointments).
- "shifts": a day or a week, with who is on duty then (a rota, an on-call plan). A list of people that says which shift each works is "people".
- "none": everything else. Goods, amounts, transactions, marks, statistics, and also lists of people outside the organisation, such as suppliers, customers and complainants. A list of the people of the organisation is "people" though it has pay or birth dates among its columns.
For "none", answer only {"rows":"none"}.

columns: every column of the table in its order, none left out, [{"column":"its name","is":"…"}]. column is the name letter for letter. is is one of these, chosen by the name of the column and its values together.
Of a person
- name: the whole name of the person the row is of. Somebody else named beside them, such as a backup, is more.
- surname, first_name: where a name is split over two columns, the one with the family name (Surname, Last name) and the one with the given name (First name). A column of middle names or initials is first_name too.
- also: another name they go by (a preferred name, a nickname).
- unit: the company, division, department or team they belong to. All such columns are unit. In a table put together from several sheets the column "sheet" has their names: it is unit where those are companies or units.
- post: the place they hold or what they work as (Job title, Role, Position, team lead, Sales Manager, engineer). Where no column has the unit and many of the values name it beside the place ("Sales North Team lead", "Payroll, Manager"), it is ["unit","post"].
- rank: only how high somebody stands (Grade, Level, Band, L5, Grade 7). A job title is post, though it says "Senior".
- phone: telephone numbers (office, direct dial, extension, mobile, pager). A short number such as an extension is phone.
- email. room: desk, room or site. duties: what they look after, or what they are asked about. reports_to: the name of the one they report to. id: a number each person has of their own, such as an employee number.
- as: in a list of members of a committee, what they are in it (chair, secretary, member).
- to_unit, to_post: a second place. In "moves" the unit and post they go to, while unit and post are those they leave. In "people" a place held beside the first.
Of a date
- what: the name of the event or the thing to be done. on: the day, the first day, a stretch of days ("4 Jan to 10 Jan"), a week, the day of a move. until: the last day. time: a column of its own for the hour. who: the person or unit in charge. place.
- shift: in "shifts", every column that holds people on duty (the first and the backup).
Other
- private: what nobody else should see. National numbers, birth dates and birthdays, home addresses and home telephones, family, bank accounts, pay, health, marks and appraisals. Such a column is thrown away. A mobile number is phone.
- more: something else by which a person might be looked for or told apart (start date, intake year, shift, school, subject, certificates, way of working, languages).
- rest: none of these (a running number, the day of the week, remarks).
A column whose cells hold several things has them all, in the order they stand: "Ann Hale, Grade 7" is "is":["name","rank"], "Facilities, Manager, Ann Hale" is "is":["unit","rank","name"], "Payroll Team lead" is "is":["unit","post"], "Manager (Team Lead)" is "is":["rank","post"].

Of the table as a whole
- org: where all of the table is of one company or one unit, its names, the largest first, ["Gaon Trading", "Facilities"]. The title of the source and [Headings over the table] tell it. [] where it is of several companies or cannot be told. The unit that made the list is not org. Where the last of the headings is the name of a unit, it has to be in org too: the table under "3 Current > 3.2 Sales Division" in "Executives of Gaon Trading" is of ["Gaon Trading","Sales Division"]. Leave out the number of a heading and words that say whose list it is, and give names alone: "3.2 Current team leads, Gaon Logistics" is ["Gaon Logistics"]. A heading that is no name of a unit ("4. Executives") is not in it, nor one for several at once ("Subsidiaries", "Offices reporting to the CEO", "Head office and branches").
- group: where the table lists the members of a body made up of people from several units (a committee, a council, a task force), the name of that body, and not in org. Otherwise null; a department is no such body.
- nested: true where one cell of a unit column writes a larger unit and a smaller one after it ("Sales North Team A"), false where a cell is one unit.
- empty: words that stand in the name column where nobody holds the place (["vacant"]).
- dial: where phone has only the last figures and the words over the table say what the whole number looks like, that as printed, ["020 7946 XXXX"].
- day: in "moves", where no column has the day and the words around the table do, "2027-01-01".
- year: where the dates have no year, the year they are in. The title of the source or the words over the table tell it.
- duty: in "shifts", what they are on for ("on-call", "front desk").
- as_of: when the table is from, where the title, the file name, the text over the table or the name of the sheet says so: "2027-03-05"; "2027-03" where only the month is given, "2027" where only the year. null if not known.
Answer with JSON only: {"rows":"people","columns":[{"column":"…","is":"name"},{"column":"…","is":["rank","post"]}],"org":[],"group":null,"nested":false,"empty":[],"dial":[],"day":null,"year":null,"duty":null,"as_of":null} or {"rows":"none"}`,
    user: (x) =>
      `[Source]\n${x.title}\n\n[Headings over the table]\n${x.table || 'none'}\n\n[Columns and their values, ${x.total} rows in all]\n${x.columns}\n\n[Some rows]\n${x.rows}`,
  },
  /** Cells that hold several things, taken apart (people/cells.ts). */
  /** Whether those on a list are there still, and which columns tell (people/former.ts). */
  former: {
    system: `Lists of people from one source. Say of each whether those on it are still in the place the list has them in, and which of its columns tell. A directory of who is where today is made from it.

- now: true where those listed are in the unit or post beside them today. A staff list, a phone list, the members of a committee, those who hold an office and those who are to take one up are true; so is a staff list with some who have left among the rest: a day of leaving that is empty for others, a status of each. True where it cannot be told.
  - false where the list is of people who have left the place it gives: former staff, previous holders, a table with nothing but previous posts, or all who have held one office in turn ("Past presidents", "Chief executives since 1990"). A list of all holders in turn is false even if today's is among them.
- was: the names of columns that give a unit or post the person of the row was in before and is no longer ("Previous team", "Former role", "Department on leaving"). [] where there is none. A column with the name of a predecessor or successor is not one of these.
- ends: the names of columns that tell, cell by cell, until when somebody is in the place, or whether they still are ("Term", "Years in office", "Left on", "Employment status"). [] where there is none. A column that gives only the day somebody began ("Joined", "Start date") is not one of these.
- office: where everybody on the list holds or held one and the same post, and no column gives it but the heading or the name over the column of names does, that post, of one: "Past presidents" is "President", "Chief executives" is "Chief executive", a column of names called "Site manager" is "Site manager". null otherwise. Words for people of many posts are no post: staff, members, officers, contacts, leavers.
Copy the names of columns letter by letter. Write every number. Output one JSON object only: {"lists":[{"n":1,"now":true,"was":[],"ends":[],"office":null},{"n":2,"now":false,"was":[],"ends":["Term"],"office":"President"}]}`,
    user: (x: { title: string; lists: Array<{ over: string; total: number; columns: string[]; rows: string[] }> }) =>
      `[Source]\n${x.title}\n\n${x.lists.map((l, i) => `[List ${i + 1}] ${l.over || 'no heading'}\nColumns and values, ${l.total} rows in all:\n${l.columns.join('\n')}\nSome rows:\n${l.rows.join('\n')}`).join('\n\n')}`,
  },
  /** What the cells of such a column say. */
  terms: {
    system: `Cells of one column of a list of people. Say of each from when until when the person is in the place, or whether they still are.

- from: when they began. until: when they left or when their term ends. Written "2019-03-01", with only a month "2019-03", with only a year "2019". null where the cell does not have it. Where there is one date, the name of the column tells which it is: under "Left on" it is until.
- there: where words tell and no date does. false where they say the person has left ("Resigned", "Retired", "Contract ended"), true where they say the person is still there or leave the end open ("Active", "On leave", "Mar 2023 – present", "2023 –"). null where the end is written, or where the cell alone does not tell.
Write every number. Output one JSON object only: {"cells":[{"n":1,"from":"2019-03","until":"2023-02","there":null},{"n":2,"from":null,"until":null,"there":false}]}`,
    user: (x: { title: string; over: string; column: string; cells: readonly string[] }) =>
      `[Source]\n${x.title}\n\n[List]\n${x.over || 'no heading'}\n\n[Column]\n${x.column}\n\n[Cells]\n${x.cells.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
  },
  cells: {
    system: `These are the cells of one column of a list of people. Each holds several things one after another. Take every cell apart and say which is which. A directory of people is made from it.

- unit: the company, division, department or team they work in, one by one, the largest first. "Gaon Trading Sales North Team A" is ["Gaon Trading","Sales North","Team A"].
  - A name of several words is one unit: "Customer Success" is ["Customer Success"], "Platform Engineering EMEA" is ["Platform Engineering EMEA"]. Part it only where what comes first is a unit by itself, as other cells show.
  - A word that a narrow column broke in two is written as one: "Procure ment" is ["Procurement"].
- from: what stands before a name and a rank and is no unit they work in, but a branch of people (a kind of staff, how they were hired, where they came from): "Contract" in "Contract Grade 7 Ann Hale". Where the place they work in is told by [Table] or by another column, it is this. unit is [] then. Decide it one way for all cells of the column.
- post: the place they hold (Team lead, Head of Sales). Where a unit stands before it, the two are parted: "Sales North Team A Team lead" is unit ["Sales North","Team A"] and post "Team lead". A post that has the name of a unit inside it stays whole ("Head of Sales", "Sales Director", "Acting Payroll Manager"), with unit []. Leave out a word at the start that says the post is held beside another ("concurrently").
- rank: how high they stand (Grade 7, L5, Associate). name: the name of the person.
Beside from, give only what is listed under [In the cells], and null for what a cell does not have. Copy the letters as they are and add none. A remark in brackets may be left out.

Give every number. Answer with JSON only: {"cells":[{"n":1,"unit":["Facilities"],"rank":"Manager","name":"Ann Hale"},{"n":2,"unit":["Sales North","Team A"]}]}`,
    user: (x) =>
      `[Source]\n${x.title}\n\n[Table]\n${x.table || 'no name'}\n\n[Column]\n${x.column}\n\n[In the cells]\n${x.kinds.join(', ')}\n\n[Cells]\n${x.cells.map((c, i) => `${i + 1}. ${c}`).join('\n')}`,
    from: 'Group',
    note: 'Notes',
    names: `These stand in the column of names of a list. Say of each what it is, in one word.

- person: the name of a person, also a first name or a surname alone, a name from anywhere in the world, or one with something beside it. Where you cannot tell, it is person.
- vacant: a word that says nobody holds the place yet: "vacant", "TBC".
- other: the name of something that is no person: a room, a desk, a unit, a line. "Front desk", "Switchboard".

Give every one, as it is written. Answer with JSON only: {"names":[{"name":"Ann Hale","is":"person"},{"name":"vacant","is":"vacant"}]}`,
  },
  /** Which of the names a source gives for units are the name of one body (people/bodies.ts). */
  bodies: {
    system: `These were taken from one source as the names of its units and bodies. A chart of the organisation is made of them. Say of each what it stands for, in one word.

- one: the name of one body. A short or common name too ("Head Office", "Finance", "Support", "Committee"), a short form, the name of a company or a country, and an office called by the post that heads it ("Office of the CFO", "Company Secretary"). Where you cannot tell, it is one.
- several: a word for several at once: "each division", "subsidiaries", "teams reporting to the CEO", "head office and branches".
- any: a word for whichever it is each time: "the department concerned", "the requesting team", "the line department".
- unnamed: the organisation that is speaking, by a common noun and no name, as any other would speak of itself: "the Company", "the Group", "our organisation". It is "the" or "our" and a common noun, whatever capitals it has. The name of a company is one, also of the company the source is about.
- other: no unit at all: the heading of a list or a chapter ("Current team leads", "Organisation"), what a person is ("Team lead", "Chief Executive"), a word for people ("Executives", "Staff").

Give every one in its order, none left out, as it is written. Answer with JSON only: {"names":[{"name":"Finance","is":"one"},{"name":"each division","is":"several"}]}`,
    user: (x) => `[Source]\n${x.title}\n\n[Names]\n${x.names.map((n) => `- ${n}`).join('\n')}`,
    ownName: `An organisation is called by each of these. Give the part of each that is a name of its own, which tells it from any other organisation. Where it is made of common words alone, that any company, office or school would use of itself, give null.
"Gaon Trading" has "Gaon". "Westbridge" has "Westbridge". "the Company" has none, nor have "our organisation" and "the Group".

Give every one, as it is written. Answer with JSON only: {"names":[{"name":"Gaon Trading","own":"Gaon"},{"name":"the Company","own":null}]}`,
    outside: {
      system: `A list has the people of one organisation, and each line says where that person works. Mostly that is a unit of the organisation, a body it runs or a company of its group. But people who are seconded, or who sit on somebody else's board, stand in the same list, with the place they are at. Say of each place how it stands to the organisation.

- in: a unit, a body or a company of the organisation, or a place inside one. A name that any organisation has ("Finance", "Operations") is in. Where you cannot tell, it is in.
- over: what the organisation itself belongs to or answers to: its parent or holding company, the ministry or authority that runs or oversees it. The organisation is part of that, not that of the organisation.
- outside: any other organisation: one beside it, another company, an association, a university, a ministry.

Give every place, as it is written. Answer with JSON only: {"names":[{"name":"Finance","is":"in"},{"name":"Chamber of Commerce","is":"outside"}]}`,
      user: (x) =>
        `[Source]\n${x.title}\n\n[Organisation]\n${x.body}\n\n[Places]\n${x.names.map((n) => `- ${n}`).join('\n')}`,
    },
    talk: {
      system: `These were taken from one source as the places people work at or belong to. Mostly they are. But in a source that is a conversation, what was taken may be only where the people write to each other. Say of each place which it is.

- body: a company, a department, a team, a project, a group, a committee, a council or a meeting that people are members of. Where you cannot tell, it is body.
- talk: only the channel through which messages go: a chat channel, a chat room, a mailing list ("#general", "Lunch group chat", "announce@").

Give every place, as it is written. Answer with JSON only: {"names":[{"name":"Finance","is":"body"},{"name":"#general","is":"talk"}]}`,
      user: (x) => `[Source]\n${x.title}\n\n[Places]\n${x.names.map((n) => `- ${n}`).join('\n')}`,
    },
  },
  /** What people with a given name go by, asked once for each name (people/forms.ts). */
  forms: {
    system: `You are given a list of given names, and write for each what else a person of that name may be called at work. It is used to see that somebody listed by their full name in one place and by a short one in another is one person.
- Short and familiar forms: "robert" gives "rob", "bob", "bobby".
- Where the name is itself a short form, every full name it may stand for: "chris" gives "christopher", "christian", "christine", "christina".
- Names of any country, as people there use them: "aleksandr" gives "sasha", "alex".
- Leave out names of other people that merely sound or look alike ("maria" and "marina"), the same name in another language ("john" and "juan"), and mere spellings ("steven" and "stephen").
- An empty list where there are none.
Give every name of the list, in its order. Answer with JSON only: {"names":[{"name":"…","forms":["…"]}]}`,
    user: (names) => names.map((n) => `- ${n}`).join('\n'),
  },
  /** The grades of a directory, put in order once (people/grades.ts). */
  grades: {
    system: `From the grades in one organisation's lists of people, write three things, in this order. They are used to find people by how senior they are ("managers and above", "the executives").

ladders: the grades by the ladder they are on. Grades given to people hired or ranked in another way are on another ladder (directors and staff; manager, associate and numbered grades).
- name: what the people on that ladder are called. grades: the grades on it.
order: all the grades, the highest first.
- The order given is a guess, from who is written before whom and who heads the unit above, and is wrong in places. Where you know how high a grade is by its name, put it right; where the name is the organisation's own, keep to the order given.
- Fit several ladders into one, with grades of about the same height next to each other.
- Write each as it is written, all of them, each once.
classes: what people in an organisation like this call several grades together, and which grades those are. Words that take in different grades are different entries. Leave none out: each ladder, what the few highest or the few lowest on a ladder are called together, and a wider word that takes in several ladders.
- words: what exactly these grades are called, with any other word for the same ("executives", "senior management"), in the singular and the plural.
- grades: all of the grades that it takes in, as they are written. Leave out a word where it differs from one organisation to the next what it takes in.
- Leave out what names one grade, a post (team lead, head of division) or a unit, and what may mean everybody who works there (staff, employees).
Answer with one JSON object only: {"ladders":[{"name":"…","grades":["…"]}],"order":["the highest grade","…","the lowest grade"],"classes":[{"words":["…"],"grades":["…"]}]}`,
    user: (grades: readonly string[]) => grades.map((g) => `- ${g}`).join('\n'),
  },
  /** What an organisation calls something it is asked for by another name (people/otherwise.ts). */
  otherwise: {
    system: `Somebody asks for a post or a unit by a word their organisation may not use. You are given the names it does use. Tell what each name that has to do with the asked one is to it.
- asked: the post or the unit the question is after, and nothing else of the question: short forms written out. Where it asks for the head of a unit or for whoever runs some work ("head of the porters", "who runs security"), that unit ("Porters").
- of: the company, body or unit the question wants it of, by its name alone and as the question writes it ("head porter at Birch Trading" gives "Birch Trading"). An empty string where none is named, or only by a word that is no name ("our company", "head office", "here").
- does: what whoever holds that post, or that unit, does in an organisation, in one line.
- names: each name on the list that has to do with that, by its number, with one of these:
  - "same": what does this here. The same work at about the same height, whatever it is called ("Caretaker" and "Building Services Officer", "bookkeeping" and "General Ledger").
  - "part": it does only a part of it, or works under it or in it.
  - "whole": it does that and a good deal more, or stands above it.
  - "other": another post or unit, in the same field or beside it.
- A post is the same as a post, and a unit as a unit.
- What the question wants to know of it (a number, a name, whether there is one) changes nothing here.
- Many organisations have none that is the same. Leave out the names that have nothing to do with it.
Answer with one JSON object only: {"asked":"…","of":"","does":"…","names":[{"n":1,"is":"same"}]}`,
    user: (question: string, names: readonly string[]) => `[Asked]\n${question}\n\n[Names]\n${numbered(names)}`,
    /** A name with what it is and where: the chair of a committee is no head of the company. */
    name: (name: string, unit: boolean, places: readonly string[], more: number) => {
      const at = `${places.join(', ')}${more ? ` and ${more} more` : ''}`;
      return `${name} (${unit ? 'unit' : 'post'}${at && (unit ? ` of ${at}` : ` in ${at}`)})`;
    },
  },
  /** What people of a grade, or of several, are called besides. */
  level: (grade: string) => [`${grade}-level`, `${grade} level`, `${grade}s`],
  told: {
    of: 'people',
    /** What a directory can be asked for: a word that means much the same as one of these asks for it, and is no name that was not found. */
    fields: [
      'phone number',
      'mobile number',
      'extension',
      'contact details',
      'email address',
      'office location',
      'job title',
      'grade',
      'department',
      'responsibilities',
      'person in charge',
      'manager',
      'staff list',
      'name of a person',
      'headcount',
    ],
    /** Words before a number or an address that say no more than that this is how to reach whoever it is of. */
    lines: [
      ...['telephone', 'phone', 'phone number', 'tel', 'tel/fax', 'fax', 'fax number', 'email', 'email address'],
      ...['contact', 'contact us', 'contact details', 'contact information', 'enquiries', 'inquiries'],
    ],
    asksWhen: ['calendar', 'schedule', 'when', 'day', 'date', 'time', 'next', 'upcoming', 'events'],
    asksDue: ['deadline', 'deadlines', 'due'],
    lightVerbs: [] as string[],
    lightWords: [] as string[],
    /** Words that ask for whoever heads what they stand by: "head of payroll", "who runs IT". */
    asksHead: [
      ...['head', 'heads', 'headed', 'boss', 'chief', 'leader', 'lead', 'leads', 'led'],
      ...['run', 'runs', 'manage', 'manages', 'managed', 'charge'],
    ],
    spans: {
      quarter: (n: number) => [`Q${n}`, `${['first', 'second', 'third', 'fourth'][n - 1]} quarter`],
      half: [['first half'], ['second half']],
      next: (weekday: string) => [`next ${weekday}`],
      parts: [['early'], ['mid'], ['late', 'end']],
    },
    /** Words behind a matter that say no more than that somebody looks after it, or is asked about it. */
    inCharge: [
      'person in charge',
      'person responsible',
      'contact person',
      'contact',
      'contacts',
      'enquiries',
      'inquiries',
      'handles',
    ],
    system: (n: { people: string; units: string; duties: string; desks: string }) =>
      `- This wiki also keeps the people, the units and the tasks its organisation charts, staff lists, phone books, lists of duties and rotas tell of. So there is one more answer to "of".
  - "people": who works in which unit and in what post or grade, somebody's phone number, email or room, who looks after something, whom to call or where to turn about something, how many such people there are, which units, companies or branches there are and who heads them, which unit a short or a former name stands for, who moves where and when, who is on duty on some day, when a meeting, an event or a deadline is, what is on or to be done in some period. Questions like these are neither "list" nor "content" but this. What anybody in some post has to do, how to apply for something, whose approval an amount needs: what a rule lays down is not this but "content".
- With "people", write SQL over ${n.people}, ${n.units}, ${n.duties} and ${n.desks} alone, and in place of what is said above about "Title", dates and counts go by this.
  - A query that picks people, units, tasks or numbers is select "Row" and nothing else. The name, unit, post, grade, phone and every column the SQL mentions are put beside it, and how many there are is counted. Asked for a column no condition is on (email, room, what they look after, when they joined), write it after "Row". Asked how many, write the query that picks those people, not one that counts. Only where the question asks how many of each, or which has the most, group by that column with count(distinct "Person No.").
  - Where one person is looked for ("Moreno's number", "who is in charge of that"), add "one": true to the reply. Not where a list or a count is asked for.
  - [Names in the question] says which unit or whom a word of the question means. Write a short name as the name given there.
  - To pick by unit, copy the "Unit" given there from beginning to end: "Unit" like 'the unit as given%'. That takes in the units under it. Where none is given, look with a short word of its name: "Unit" like '%word%'. Asked which units or companies there are somewhere, take from ${n.units} those right under it, with "Under" = 'the unit as given'; where none is given, "Under" like '%its name'.
  - For a list that one source gives, look with "Source" like '%its title%'.
  - Put no condition on "Time": who is there now and who was, or is yet to come, are told apart by themselves. Only where the question asks who comes next write "Time" = 'to come', and only where it asks who held a post before, "Time" = 'before'. Asked since when or until when, write "Since" and "Until" after "Row". When grouping, take "Time" = 'now'.
  - Pick by post, grade and the other columns with the values written below. A word that covers several of them (executives, managers, juniors) is all of those, with in (…). A word for several grades together is picked as it is written under "Grade".
  - Where a post or a unit is asked for by a word that is not written below and one written below is the same by another name, pick by that one and give both in "says": "the caretaker (called Building Services Officer here)".
  - "Grade" is written from the highest down. "Manager and above" is Manager and all that stand before it, "associate and below" is Associate and all that stand after it, with in (…).
  - Take the year out of a text with year("column"): "since 2023" is year("Joined") >= 2023.
  - Asked who looks after something or whom to call about it, take what fits from [Work and numbers close to the question] and look with the words written there; where none fits, join short words for that work with or. People are found by "Looks after" of ${n.people}, desks and places (front desk, customer service, help desk, meeting room) by "Name" and "For" of ${n.desks}, units by "Name" of ${n.units}. Where it may be a person or a desk, write a query for each.
  - Whoever holds two posts at once is found not by "Looks after" but with "Person No." in (select "Person No." from ${n.people} where "Time" = 'now' group by "Person No." having count(*) > 1).
  - Who heads a unit is "Head" in ${n.units}. Its short and former names are under "Also called".
  - Pick somebody by the name alone and put no condition on "Post" or "Grade". With no more than a first or a last name, look with "Name" like '%Moreno%'.
  - Tasks, meetings and events, deadlines and duty rotas are in ${n.duties}; take them the earliest first (order by "Date").
    - For some period, take what overlaps it: "Date" >= 'its first day' and "Begins" <= 'its last day'. Copy the days [Names in the question] gives for a period. A month or a day without a year is the one to come.
    - Where what the question speaks of stands in [Dated things close to the question] under another name, look for it by that name: "Task" in ('…'). Asked for a kind of thing (meetings, events, training), give every one of them that is of it and add like '%meeting%' with or.
    - Asked when something is, or what there is, with no period named, add "Turn" = 'next', so that what comes round is not listed over and over.
    - Asked by when, or what is due or to be handed in, add "Due by" = 'due'.
    - For who is on duty on a day, look with "Task" like '%duty%' and "Date".
  - For example: {"asks": "…", "of": "people", "one": true, "queries": [{"sql": "select \\"Row\\" from ${n.people} where …", "says": "…"}]}`,
    columns: {
      people: {
        row: 'Row',
        person: 'Person No.',
        name: 'Name',
        unit: 'Unit',
        post: 'Post',
        rank: 'Grade',
        about: 'Looks after',
        phone: 'Phone',
        email: 'Email',
        room: 'Room',
        when: 'Time',
        from: 'Since',
        until: 'Until',
        source: 'Source',
      },
      units: {
        row: 'Row',
        name: 'Name',
        also: 'Also called',
        unit: 'Unit',
        up: 'Under',
        kind: 'Kind',
        head: 'Head',
        post: "Head's post",
        people: 'People',
        phone: 'Main phone',
      },
      duties: {
        row: 'Row',
        what: 'Task',
        who: 'Who',
        unit: 'Unit',
        names: 'People',
        when: 'When',
        on: 'Date',
        from: 'Begins',
        round: 'Turn',
        deadline: 'Due by',
        to: 'Goes to',
        form: 'Form',
        place: 'Place',
        source: 'Source',
      },
      desks: {
        row: 'Row',
        name: 'Name',
        unit: 'Unit',
        phone: 'Phone',
        about: 'For',
        room: 'Room',
        source: 'Source',
      },
    },
    when: { now: 'now', next: 'to come', past: 'before' },
    asOf: (day: string) => `as a source of ${day} has it`,
    round: { past: 'gone', next: 'next', later: 'later' },
    due: 'due',
    dates: {
      within: (from, to, n, since) =>
        `${from === to ? `On ${from}` : `From ${from} to ${to}`}, ${n} dated ${n === 1 ? 'thing' : 'things'}${
          since
            ? ` (over before today, ${since.today}: ${since.over}; still to come: ${since.ahead}${since.someDay ? `; over or not, nobody can say, for want of a day: ${since.someDay}` : ''})`
            : ''
        }:`,
      tally: (x) =>
        `Counted: ${[
          x.due.n && `${x.due.n} due${perDay(x.due)}`,
          x.held.n && `${x.held.n} held${perDay(x.held)}`,
          x.someDay && `${x.someDay} on a day not given`,
        ]
          .filter(Boolean)
          .join(', ')}`,
      ahead: (n: number) =>
        `Still to come, ${n} dated ${n === 1 ? 'thing' : 'things'} (of what comes round, the next day only):`,
      undated: (n: number) => `Done on certain days of the week or every so often, on no set date, ${n}:`,
      by: (day: string) => `by ${day} (due)`,
      someDay: (span: string) => `${span} (no day is given)`,
    },
    nextOn: (day: string) => `next on ${day}`,
    /** What a unit is that people sit in beside their own. */
    body: 'a committee or council of people who work in other units',
    tables: (x: {
      names: { people: string; units: string; duties: string; desks: string };
      people: number;
      units: number;
      duties: number;
      desks: number;
      grades: string[];
      classes: Array<{ words: string[]; grades: string[] }>;
      columns: string;
      read: string[];
      near: string[];
      dates: string[];
    }) => `[${x.names.people}] People: a row for each place somebody has, ${x.people} rows. "Row" (number of the row), "Person No." (one for each person), "Name", "Unit" ('division > department > team'), "Looks after", "Phone" (several set apart by commas), "Email", "Room", "Since", "Until", "Source" (titles of the sources that tell it) and these columns
- "Grade" (text, the highest first): ${x.grades.map((g) => `'${g}'`).join(', ')}${x.classes.map((k) => `\n  - ${k.words.join(', ')}: ${k.grades.map((g) => `'${g}'`).join(', ')}`).join('')}
${x.columns}

[${x.names.units}] Units: a row for each, ${x.units} rows
- "Row", "Name", "Also called" (short names, former names), "Unit" (down to the unit itself, 'division > department > team'), "Under" ("Unit" of the one right above, 'division > department'), "Kind" (told of a committee or council), "Head" (name), "Head's post", "People" (number, with the units under it), "Main phone" (numbers with nobody's name to them, such as a front desk)

[${x.names.duties}] Tasks: a row for each meeting, deadline, event or other task with a set time, and each day of a rota, ${x.duties} rows. What comes round has a row for every day it comes on in the year ahead
- "Row", "Task", "Who" (as written), "Unit" (whose it is), "People" (names), "When" (as written), "Date" ('YYYY-MM-DD'; the last day of what takes several, empty where there is no set day), "Begins" (the first day of what takes several, else the same day), "Turn" ('gone', 'next' for the one to come, 'later' for those after it), "Due by" ('due' where it has to be finished by that day), "Goes to", "Form", "Place", "Source"

[${x.names.desks}] Numbers: a row for each desk, service or room that has a number and nobody's name, ${x.desks} rows
- "Row", "Name" ('Front desk', 'IT help desk'), "Unit", "Phone", "For" (what it is called about), "Room", "Source"

[Names in the question]
${x.read.length ? x.read.map((l) => `- ${l}`).join('\n') : 'none'}${x.near.length ? `\n\n[Work and numbers close to the question]\n${x.near.map((l) => `- ${l}`).join('\n')}` : ''}${x.dates.length ? `\n\n[Dated things close to the question]\n${x.dates.map((l) => `- ${l}`).join('\n')}` : ''}`,
    /** What a word of the question means: units by where they stand, people by their line. */
    means: {
      unit: (word: string, path: string, n: number, under: string[]) =>
        `"${word}": the unit '${path}' (${n} people${under.length ? `; right under it: ${under.join(', ')}` : ''})`,
      person: (word: string, line: string, number: number) => `"${word}": the person ${line} ("Person No." ${number})`,
      post: (word: string, n: number) =>
        `"${word}": only ${n} ${n === 1 ? 'person has' : 'people have'} a post written just so. If the word takes in several grades or posts, do not pick by this post but by all the "Grade" values it covers, with in (…)`,
      source: (title: string) => `the list in the source '${title}'`,
      period: (words: string, from: string, to: string) =>
        from === to ? `"${words}": '${from}'` : `"${words}": '${from}' to '${to}'`,
      more: (word: string, n: number) => `"${word}" fits ${n} more`,
      others: (n: number) => `${n} more`,
    },
    /** What came out of the queries: what was looked for, and how many there are. */
    result: {
      people: (says: string, n: number) => `${says}: ${n} ${n === 1 ? 'person' : 'people'}`,
      units: (says: string, n: number) => `${says}: ${n} ${n === 1 ? 'unit' : 'units'}`,
      duties: (says: string, n: number) => `${says}: ${n} ${n === 1 ? 'task' : 'tasks'}`,
      desks: (says: string, n: number) => `${says}: ${n} ${n === 1 ? 'number' : 'numbers'}`,
      rows: (says: string, n: number) => (n > 1 ? `${says}: ${n} rows` : says),
      in: (unit: string, n: number) => `${unit || 'no unit given'} ${n}`,
      spread: (units: string) => `By unit: ${units}`,
      more: (n: number) => `${n} more rows are not given here.`,
      elsewhen: (n: number) =>
        `Not there now (were before, or are yet to come; not in the number above): ${n} ${n === 1 ? 'person' : 'people'}`,
      namesakes: (names: string) =>
        `Different people of the same name: ${names}. Tell of them as different people, and never as one person's career.`,
      asOf: 'Source of',
      old: "Whoever has a day under 'Source of' is only in a source of that day. Say of when the source is, and do not say that they are there today. Where one post has several, answer with the one of the newest source first, and tell of the others as those an earlier source names.",
      times: (name: string, n: number) => `${n} called ${name}`,
      narrow: (what: string, units: string) =>
        `${what}\nWhich of them is meant cannot be told. By unit: ${units}\nIn the answer say only how many there are and how many in which unit, and ask for the unit or the whole name. Do not pick one of them.`,
    },
    /** Found by the names alone, with no query. */
    found: {
      people: (n: number, shown: number) =>
        n > shown ? `${shown} of the ${n} people it fits:` : `People it fits: ${n}`,
      unit: (path: string) => `Unit ${path}`,
      head: 'Head',
      size: (n: number) => `${n} people, with the units under it`,
      also: 'Also called',
      desks: 'Main phone',
      under: 'Units under it',
      members: 'People',
      others: 'Fits less well, or did before',
      asOf: 'Day of the source that says so (an old one)',
      before: 'Before',
      former: 'Earlier number',
      roles: 'Also',
      duties: 'Tasks',
      boss: 'Reports to',
    },
    /** What it is called here, or what comes nearest to it (people/otherwise.ts). */
    other: (same: boolean, lines: string[]) =>
      `${
        same
          ? 'What the question asks for goes by another name here, and these are the answer to it: say what it is called here, and who holds it or heads it. Do not say that it was not found.'
          : 'Nothing here is called so, and nothing here is quite the same. The nearest to it are these. Say that there is none by that name, and give those of these that would be of use as the nearest.'
      }\n${listed(lines)}`,
    none: (x) =>
      [
        x.missing &&
          `The organisation charts, staff lists and phone books have no such place: ${x.missing}. Say that nobody and no number of it was found. Do not give somebody from elsewhere as being there, or as holding the same post.`,
        `Among the people, units and tasks taken from the organisation charts, staff lists, phone books and schedules none quite meets this: ${x.says.join(' / ')}.`,
        x.fit.length &&
          `By the names in the question there are these. Say that none meets what is asked, and tell of these.\n${listed(x.fit)}`,
        x.near.length &&
          `Work and numbers close to the question are these. Where one of them looks after what is asked, answer from it; say nothing of those that have nothing to do with it.\n${listed(x.near)}`,
        x.dates.length &&
          `Dated things close to the question are these. Where one of them is what is asked, answer with its day; say nothing of those that have nothing to do with it.\n${listed(x.dates)}`,
        'Where a passage found tells it, answer from that; where nothing does, say that it was not found. Do not guess at a name, a number or a count.',
      ]
        .filter(Boolean)
        .join('\n'),
    note: (text: string) =>
      `Put together, person by person, unit by unit and day by day, from the organisation charts, staff lists, phone books and schedules among the sources. Who is where and in what post, phone numbers and email, how many people there are, who heads a unit, what lies under it and when something is are answered from this. Where a passage found shows a place or a number of another time, this is what holds. What is marked "before" is not where somebody is now: say so. Where a heading says what something is called here, that is what the question asks for: answer with it, and say what it is called. The condition a heading names is met by everybody below it, and the number it gives is the number: do not count or add up rows. Where several people share a name, give each with their unit and do not make one person of them. Copy a phone number as it is written. A day with "by" and "(due)" is the last day for it; of what comes round, tell the next day and how often. Asked for a list, give every row. Do not write as if it were here what is not.\n${text}`,
  },
};
